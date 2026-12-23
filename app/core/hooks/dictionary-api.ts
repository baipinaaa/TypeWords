import { logTtsDebug } from './kokoro'

/**
 * 桌面端单词发音（在线词典音频，句子/文章朗读不走这里）
 *
 * 1) 首选 freeDictionaryAPI（https://github.com/meetDeveloper/freeDictionaryAPI）：
 *    GET https://api.dictionaryapi.dev/api/v2/entries/en/<word> → phonetics[].audio（英式优先）
 * 2) 兜底：有道 dictvoice 音频（与原版网页版同款音源）。
 *    实测 freeDictionaryAPI 返回的 api.dictionaryapi.dev/media/... 音频地址目前是 404，
 *    其音频加载/播放失败时改播有道音频（本会话内记住媒体不可用，后续单词直接走有道，避免延迟）。
 * 3) 都失败返回 false，由调用方继续回退到 Kokoro 离线合成。
 */

export type WordAudioAccent = 'uk' | 'us'

export interface OnlineWordAudioOptions {
  accent: WordAudioAccent
  rate?: number
  volume?: number
  onPlay?: () => void
  onEnd?: () => void
  isCancelled?: () => boolean
}

const DICTIONARY_API_BASE = 'https://api.dictionaryapi.dev/api/v2/entries/en/'
const YOUDAO_AUDIO_API = 'https://dict.youdao.com/dictvoice?audio='
const FETCH_TIMEOUT_MS = 8000

interface DictionaryPhonetic {
  audio?: string
}

interface DictionaryEntry {
  phonetics?: DictionaryPhonetic[]
}

const dictionaryAudioUrlCache = new Map<string, string>()
const dictionaryLookupPending = new Map<string, Promise<string | null>>()
/** 本次会话里 freeDictionaryAPI 的音频媒体地址是否已确认不可用 */
let dictionaryMediaBroken = false

let activeOnlineAudio: HTMLAudioElement | null = null
let onlinePlaybackToken = 0

function stopActiveOnlineAudio() {
  if (!activeOnlineAudio) return
  const audio = activeOnlineAudio
  activeOnlineAudio = null
  audio.onended = null
  audio.onerror = null
  try {
    audio.pause()
    audio.currentTime = 0
  } catch {
    /* ignore */
  }
}

/** 停止当前的在线单词音频（新的播放/取消练习时调用） */
export function cancelOnlineWordAudio() {
  onlinePlaybackToken++
  stopActiveOnlineAudio()
}

function pickDictionaryAudioUrl(data: unknown, accent: WordAudioAccent): string | null {
  if (!Array.isArray(data)) return null
  const urls: string[] = []
  for (const entry of data as DictionaryEntry[]) {
    const phonetics = entry?.phonetics
    if (!Array.isArray(phonetics)) continue
    for (const p of phonetics) {
      let audio = typeof p?.audio === 'string' ? p.audio.trim() : ''
      if (!audio) continue
      if (audio.startsWith('//')) audio = `https:${audio}`
      urls.push(audio)
    }
  }
  if (!urls.length) return null
  const prefs = accent === 'uk' ? ['-uk', '-gb'] : ['-us']
  for (const pref of prefs) {
    const hit = urls.find(url => url.toLowerCase().includes(pref))
    if (hit) return hit
  }
  return urls[0]
}

function fetchDictionaryAudioUrl(word: string, accent: WordAudioAccent): Promise<string | null> {
  const key = `${accent}|${word}`
  const cached = dictionaryAudioUrlCache.get(key)
  if (cached) return Promise.resolve(cached)
  const inFlight = dictionaryLookupPending.get(key)
  if (inFlight) return inFlight
  const task = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const resp = await fetch(`${DICTIONARY_API_BASE}${encodeURIComponent(word)}`, {
        signal: controller.signal,
      })
      if (!resp.ok) {
        logTtsDebug('dictapi.http', `${word} ${resp.status}`)
        return null
      }
      const url = pickDictionaryAudioUrl(await resp.json(), accent)
      if (url) dictionaryAudioUrlCache.set(key, url)
      logTtsDebug('dictapi.lookup', `${word} -> ${url ? url.split('/').pop() : 'no-audio'}`)
      return url
    } catch (error) {
      logTtsDebug('dictapi.fail', `${word} ${String(error)}`)
      return null
    } finally {
      clearTimeout(timer)
      dictionaryLookupPending.delete(key)
    }
  })()
  dictionaryLookupPending.set(key, task)
  return task
}

function getYoudaoAudioUrl(word: string, accent: WordAudioAccent): string {
  return `${YOUDAO_AUDIO_API}${encodeURIComponent(word)}&type=${accent === 'uk' ? 1 : 2}`
}

/**
 * 用 <audio> 播放一个在线音频地址。
 * true = 已开始播放（或已被新的播放取代）；false = 加载/播放失败
 */
async function playOnlineAudioUrl(
  url: string,
  token: number,
  options: OnlineWordAudioOptions
): Promise<boolean> {
  stopActiveOnlineAudio()
  const audio = new Audio(url)
  audio.preload = 'auto'
  if (typeof options.volume === 'number') {
    audio.volume = Math.min(1, Math.max(0, options.volume))
  }
  if (typeof options.rate === 'number' && options.rate > 0) {
    audio.playbackRate = Math.min(4, Math.max(0.25, options.rate))
  }
  activeOnlineAudio = audio
  let started = false
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    if (activeOnlineAudio === audio) activeOnlineAudio = null
    if (token === onlinePlaybackToken) options.onEnd?.()
  }
  audio.onended = finish
  audio.onerror = () => {
    if (!started) return
    finish()
  }
  try {
    await audio.play()
  } catch (error) {
    if (activeOnlineAudio === audio) activeOnlineAudio = null
    finished = true
    logTtsDebug('online.play.fail', `${url.split('/').pop() || url} ${String(error)}`)
    return false
  }
  if (token !== onlinePlaybackToken) {
    if (activeOnlineAudio === audio) {
      activeOnlineAudio = null
      try {
        audio.pause()
      } catch {
        /* ignore */
      }
    }
    return true
  }
  started = true
  logTtsDebug('online.play', url.split('/').pop() || url)
  options.onPlay?.()
  return true
}

/**
 * 播放单词的在线词典音频。
 * true = 已开始播放（或调用已取消）；false = 所有在线音源都失败，调用方应回退到 Kokoro。
 */
export async function playOnlineWordAudio(
  word: string,
  options: OnlineWordAudioOptions
): Promise<boolean> {
  const content = (word || '').trim()
  if (!content || typeof Audio === 'undefined') return false
  if (options.isCancelled?.()) return true
  const token = ++onlinePlaybackToken
  stopActiveOnlineAudio()

  if (!dictionaryMediaBroken) {
    const dictionaryUrl = await fetchDictionaryAudioUrl(content, options.accent)
    if (token !== onlinePlaybackToken) return true
    if (options.isCancelled?.()) return true
    if (dictionaryUrl) {
      const played = await playOnlineAudioUrl(dictionaryUrl, token, options)
      if (played) return true
      if (token !== onlinePlaybackToken) return true
      // 媒体地址不可用（实测 404）：本会话内不再尝试 freeDictionaryAPI 的音频，后续直接走有道
      dictionaryMediaBroken = true
      logTtsDebug('dictapi.media-broken', dictionaryUrl.split('/').pop() || dictionaryUrl)
    }
  }
  if (options.isCancelled?.()) return true
  if (token !== onlinePlaybackToken) return true
  return playOnlineAudioUrl(getYoudaoAudioUrl(content, options.accent), token, options)
}
