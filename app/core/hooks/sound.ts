import { onMounted, watchEffect } from 'vue'
import { useSettingStore } from '../stores/setting'
import { ref } from 'vue'

import { ENV, PronunciationApi, SoundFileOptions } from '../config/env'
import { Toast } from '@/base'
import { isDesktop } from '../utils/desktop'
import { cancelKokoroAudio, isKokoroAvailable, logTtsDebug, playKokoro } from './kokoro'
import { cancelOnlineWordAudio, playOnlineWordAudio } from './dictionary-api'
import { getDesktopTtsVoice } from './desktop-tts'

/**
 * 获取当前浏览器的 OS+浏览器 组合 key，用于 ttsVoiceMap 的索引
 * 返回如 "mac+chrome" / "windows+edge" / "ios+safari" 等固定组合
 */
export function getBrowserKey(): string {
  if (typeof navigator === 'undefined') return 'unknown+unknown'
  const ua = navigator.userAgent

  let os = 'unknown'
  if (/iPad|iPhone|iPod/.test(ua)) {
    os = 'ios'
  } else if (/Android/.test(ua)) {
    os = 'android'
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    os = 'mac'
  } else if (/Windows/.test(ua)) {
    os = 'windows'
  } else if (/Linux/.test(ua)) {
    os = 'linux'
  }

  let browser = 'unknown'
  if (/Edg\//.test(ua)) {
    browser = 'edge'
  } else if (/OPR\/|Opera/.test(ua)) {
    browser = 'opera'
  } else if (/Chrome\//.test(ua)) {
    browser = 'chrome'
  } else if (/Firefox\//.test(ua)) {
    browser = 'firefox'
  } else if (/Safari\//.test(ua)) {
    browser = 'safari'
  }

  return `${os}+${browser}`
}

export function useSound(audioSrcList?: string[], audioFileLength?: number) {
  let audioList = ref<HTMLAudioElement[]>([])
  let audioLength = ref(1)
  let index = ref(0)

  onMounted(() => {
    if (audioSrcList) setAudio(audioSrcList, audioFileLength)
  })

  //这里同一个音频弄好几份是为了快速打字是，可同时发音
  function setAudio(audioSrcList2: string[], audioFileLength2?: number) {
    //@ts-ignore
    if (import.meta.server) return
    if (audioFileLength2) audioLength.value = audioFileLength2
    audioList.value = []
    for (let i = 0; i < audioLength.value; i++) {
      audioSrcList2.map(src => audioList.value.push(new Audio(ENV.RESOURCE_URL + src)))
    }
    index.value = 0
  }

  function play(volume: number = 100) {
    index.value++
    if (audioList.value.length > 1 && audioList.value.length !== audioLength.value) {
      let htmlAudioElement = audioList.value[index.value % audioList.value.length]
      if (htmlAudioElement) {
        htmlAudioElement.volume = volume / 100
        void htmlAudioElement.play().catch(() => {})
      }
    } else {
      let htmlAudioElement1 = audioList.value[index.value % audioLength.value]
      if (htmlAudioElement1) {
        htmlAudioElement1.volume = volume / 100
        void htmlAudioElement1.play().catch(() => {})
      }
    }
  }

  return { play, setAudio }
}

let keyboardPlayFn: ((volume: number) => void) | null = null
export function usePlayKeyboardAudio() {
  const settingStore = useSettingStore()

  if (!keyboardPlayFn) {
    const { play, setAudio } = useSound()

    watchEffect(() => {
      if (!settingStore.keyboardSound) return
      if (!SoundFileOptions.find(v => v.label === settingStore.keyboardSoundFile)) {
        settingStore.keyboardSoundFile = '机械键盘2'
      }
      let urlList = getAudioFileUrl(settingStore.keyboardSoundFile)
      setAudio(urlList, urlList.length === 1 ? 4 : 1)
    })

    keyboardPlayFn = play
  }

  function playAudio() {
    if (settingStore.keyboardSound) {
      keyboardPlayFn!(settingStore.keyboardSoundVolume)
    }
  }

  return playAudio
}

let playBeep = null
export function usePlayBeep() {
  const settingStore = useSettingStore()
  if (!playBeep) {
    const { play } = useSound([`/sound/beep.wav`], 1)
    playBeep = play
  }

  function playAudio() {
    if (settingStore.effectSound) {
      playBeep(settingStore.effectSoundVolume)
    }
  }

  return playAudio
}

export function usePlayCorrect() {
  const settingStore = useSettingStore()
  const { play } = useSound([`/sound/correct.wav`], 1)

  function playAudio() {
    if (settingStore.effectSound) {
      play(settingStore.effectSoundVolume)
    }
  }

  return playAudio
}

const activeWordPlayCountMap = new Map<string, number>()
let resetWordPlayCountTimer = -1

export function resetActiveWordPlayCount(word: string) {
  if (!word) return
  activeWordPlayCountMap.delete(word.trim().toLowerCase())
}

let cachedWordAudio: HTMLAudioElement | null = null
let wordPlaybackGeneration = 0
let ttsPlaybackGeneration = 0

function getCachedWordAudio(): HTMLAudioElement | null {
  if (!cachedWordAudio && typeof Audio !== 'undefined') {
    cachedWordAudio = new Audio()
  }
  return cachedWordAudio
}

export function cancelWordPracticeAudio() {
  wordPlaybackGeneration++
  ttsPlaybackGeneration++
  cancelKokoroAudio()
  cancelOnlineWordAudio()
  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.pause()
    speechSynthesis.cancel()
  }
  const wordAudio = getCachedWordAudio()
  if (wordAudio) {
    wordAudio.onended = null
    wordAudio.onerror = null
    wordAudio.pause()
    wordAudio.currentTime = 0
  }
}

/**
 * 桌面端发音链（模块级、不依赖 Pinia，可以安全地从事件回调调用）。
 *
 * 之所以不直接用 `useTTsPlayAudio()`：那个函数内部要 `useSettingStore()`，
 * 在 practise 页的事件回调用里调用会抛错，导致单词发音静默中断
 * （现场日志：只留下 `playAudio.desktop`，从未出现 `play.enter`）。
 */
async function playDesktopTtsChainStandalone(text: string, options: TTsPlayOptions) {
  const generation = ++ttsPlaybackGeneration
  const sharedOptions = {
    rate: options.rate,
    volume: options.volume,
    onEnd: () => {
      if (generation !== ttsPlaybackGeneration) return
      options.onEnd?.()
    },
  }
  try {
    const sid = getDesktopTtsVoice()
    logTtsDebug('chain.standalone', `kokoro sid=${sid} text=${text.slice(0, 24)}`)
    if (await playKokoro(text, { ...sharedOptions, sid })) return
    if (generation !== ttsPlaybackGeneration) return
    // Kokoro 不可用（资源缺失/合成失败）：退到 WebView2 的系统 TTS（英式）
    if (typeof speechSynthesis === 'undefined') return
    logTtsDebug('chain.standalone.speech', text.slice(0, 24))
    const msg = new SpeechSynthesisUtterance(text)
    msg.rate = options.rate ?? 1
    msg.volume = options.volume ?? 1
    msg.lang = 'en-GB'
    msg.onend = () => options.onEnd?.()
    msg.onerror = () => options.onEnd?.()
    speechSynthesis.speak(msg)
  } catch (error) {
    console.warn('[desktop-tts] 桌面发音链异常', error)
    logTtsDebug('chain.standalone.error', String(error))
  }
}

function isSingleWordText(text: string): boolean {
  const value = (text || '').trim()
  if (!value || value.length > 40) return false
  return !/\s/.test(value)
}

/**
 * 桌面端单词发音：先播在线词典音频（freeDictionaryAPI → 有道 dictvoice 兜底），
 * 全部不可用时再回退到 Kokoro 离线合成（playDesktopTtsChainStandalone）。
 */
async function playDesktopWordAudioStandalone(
  word: string,
  options: {
    accent: 'uk' | 'us'
    rate?: number
    volume?: number
    onEnd?: () => void
    onPlay?: () => void
    isCurrent: () => boolean
  }
) {
  try {
    const played = await playOnlineWordAudio(word, {
      accent: options.accent,
      rate: options.rate,
      volume: options.volume,
      onEnd: options.onEnd,
      onPlay: options.onPlay,
      isCancelled: () => !options.isCurrent(),
    })
    if (played || !options.isCurrent()) return
    logTtsDebug('chain.word.kokoro', word.slice(0, 24))
    options.onPlay?.()
    await playDesktopTtsChainStandalone(word, {
      rate: options.rate,
      volume: options.volume,
      onEnd: options.onEnd,
    })
  } catch (error) {
    console.warn('[desktop-tts] 单词发音链异常', error)
    logTtsDebug('chain.word.error', String(error))
  }
}

export function usePlayWordAudio() {
  const settingStore = useSettingStore()

  onMounted(() => {
    // @ts-ignore SSR guard
    if (import.meta.server) return
    getCachedWordAudio()
  })

  function playAudio(word: string, handle: boolean = true, onEnd?: () => void, onPlay?: () => void) {
    const wordAudio = getCachedWordAudio()
    if (!word || !wordAudio) return
    cancelWordPracticeAudio()
    const generation = ++wordPlaybackGeneration
    let playbackRate = settingStore.wordSoundSpeed
    if (handle) {
      const key = word.trim().toLowerCase()
      const count = activeWordPlayCountMap.get(key) ?? 0
      if (count % 3 !== 0) {
        playbackRate = playbackRate * 0.75
        Toast.success('0.75倍速播放')
      } else {
        Toast.closeAll()
      }
      activeWordPlayCountMap.set(key, count + 1)

      //5秒后重置，以免隔了很久播放，还是0.75倍
      clearTimeout(resetWordPlayCountTimer)
      resetWordPlayCountTimer = setTimeout(() => {
        activeWordPlayCountMap.set(key, 0)
      }, 5000)
    }
    // console.log('playAudio-handle', handle, playbackRate)
    let onended = () => {
      if (generation !== wordPlaybackGeneration) return
      onEnd?.()
    }

    // 桌面版：单词走在线词典音频（freeDictionaryAPI → 有道），失败回退 Kokoro；
    // 句子/文章文本直接走 Kokoro 离线合成
    if (isDesktop()) {
      const volume = settingStore.wordSoundVolume / 100
      logTtsDebug('playAudio.desktop', `${word} rate=${playbackRate} vol=${volume}`)
      if (isSingleWordText(word)) {
        void playDesktopWordAudioStandalone(word, {
          accent: settingStore.soundType === 'uk' ? 'uk' : 'us',
          rate: playbackRate,
          volume,
          onEnd: onended,
          onPlay,
          isCurrent: () => generation === wordPlaybackGeneration,
        })
      } else {
        void playDesktopTtsChainStandalone(word, { rate: playbackRate, volume, onEnd: onended })
        onPlay?.()
      }
      return
    }
    logTtsDebug('playAudio.web', `${word} rate=${playbackRate}`)

    let url = `${PronunciationApi}${word}&type=2`
    if (settingStore.soundType === 'uk') {
      url = `${PronunciationApi}${word}&type=1`
    }
    wordAudio.onended = onended
    wordAudio.onplay = () => onPlay?.()
    wordAudio.onerror = () => {
      if (generation !== wordPlaybackGeneration) return
      const ttsPlay = useTTsPlayAudio()
      ttsPlay(word, { rate: playbackRate, onEnd: onended })
    }
    wordAudio.src = url
    wordAudio.volume = settingStore.wordSoundVolume / 100
    wordAudio.playbackRate = playbackRate
    void wordAudio.play()
  }

  return playAudio
}

function getVoicesAsync() {
  return new Promise(resolve => {
    const voices = speechSynthesis.getVoices()
    if (voices.length) return resolve(voices)

    speechSynthesis.onvoiceschanged = () => {
      resolve(speechSynthesis.getVoices())
    }
  })
}

export interface TTsPlayOptions {
  rate?: number
  volume?: number
  pitch?: number
  lang?: string
  onEnd?: () => void
}

export function useTTsPlayAudio() {
  const settingStore = useSettingStore()

  function playWithSpeechSynthesis(text: string, options: TTsPlayOptions = {}) {
    if (typeof speechSynthesis === 'undefined') return
    const generation = ++ttsPlaybackGeneration
    speechSynthesis.cancel() // 防止 Chrome 队列卡死
    let msg = new SpeechSynthesisUtterance(text)
    msg.rate = options.rate ?? settingStore.wordSoundSpeed
    msg.volume = options.volume ?? settingStore.wordSoundVolume / 100
    msg.pitch = options.pitch ?? 1
    msg.lang = options.lang ?? 'en-US'
    msg.onend = () => options.onEnd?.()
    msg.onerror = () => options.onEnd?.()
    getVoicesAsync().then((voices: any[]) => {
      if (generation !== ttsPlaybackGeneration) return
      // 优先使用用户在当前浏览器配置的声色
      const browserKey = getBrowserKey()
      const savedVoiceName = settingStore?.ttsVoiceMap?.find(v => v.key === browserKey)?.voice
      if (savedVoiceName) {
        const savedVoice = voices.find(v => v.name === savedVoiceName)
        if (savedVoice) {
          msg.voice = savedVoice
          speechSynthesis.speak(msg)
          return
        }
      }
      // 回退：优先找 Emma / US，否则取第一个英文声色
      let voiceList = voices.filter(v => v.lang === 'en-US')
      if (voiceList && voiceList.length) {
        msg.voice = voiceList.find(v => v.name.includes('US') || v.name.includes('Emma')) ?? voiceList[0]
      }
      speechSynthesis.speak(msg)
    })
  }

  function play(text: string, options: TTsPlayOptions = {}) {
    if (!text) return
    // 桌面版（离线）：Kokoro-82M 离线合成；资源缺失/失败时回退到系统 TTS
    logTtsDebug('play.enter', `desktop=${isKokoroAvailable()} text=${text.slice(0, 24)}`)
    if (isKokoroAvailable()) {
      void playDesktopTtsChain(text, options)
      return
    }
    playWithSpeechSynthesis(text, options)
  }

  async function playDesktopTtsChain(text: string, options: TTsPlayOptions) {
    const generation = ++ttsPlaybackGeneration
    const sid = getDesktopTtsVoice()
    const sharedOptions = {
      rate: options.rate ?? settingStore.wordSoundSpeed,
      volume: options.volume ?? settingStore.wordSoundVolume / 100,
      onEnd: () => {
        if (generation !== ttsPlaybackGeneration) return
        options.onEnd?.()
      },
    }

    logTtsDebug('chain.start', `kokoro sid=${sid} text=${text.slice(0, 24)}`)
    if (await playKokoro(text, { ...sharedOptions, sid })) return
    logTtsDebug('chain.kokoro-fail', text.slice(0, 24))
    if (generation !== ttsPlaybackGeneration) return
    // 内置引擎不可用（如资源缺失）时，回退到 WebView2 的系统 TTS
    logTtsDebug('chain.speechSynthesis', text.slice(0, 24))
    playWithSpeechSynthesis(text, options)
  }

  return play
}

export function usePlayAudio(url: string) {
  void new Audio(url).play().catch(() => {})
}

export function getAudioFileUrl(name: string) {
  if (name === '机械键盘') {
    return [
      `/sound/key-sounds/jixie/机械0.mp3`,
      `/sound/key-sounds/jixie/机械1.mp3`,
      `/sound/key-sounds/jixie/机械2.mp3`,
      `/sound/key-sounds/jixie/机械3.mp3`,
    ]
  } else {
    return [`/sound/key-sounds/${name}.mp3`]
  }
}
