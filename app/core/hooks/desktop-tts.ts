import { computed, ref } from 'vue'

/**
 * 桌面版离线发音音色选择
 *
 * 内置 Kokoro-82M（sherpa-onnx 的 kokoro-multi-lang-v1_0 模型），只保留英式英语 8 个音色
 * （模型只带英式音色 + 只打包 lexicon-gb-en.txt，体积最小）。用户可在设置里切换，
 * 选择存 localStorage；合成失败时自动回退到 WebView2 的系统 TTS。
 */
export interface KokoroVoice {
  /** 与 sherpa-onnx 模型 voices.bin 对应的说话人 id */
  sid: number
  id: string
  label: string
}

export const KOKORO_VOICES: KokoroVoice[] = [
  { sid: 20, id: 'bf_alice', label: 'bf_alice（英式女声）' },
  { sid: 21, id: 'bf_emma', label: 'bf_emma（英式女声）' },
  { sid: 22, id: 'bf_isabella', label: 'bf_isabella（英式女声）' },
  { sid: 23, id: 'bf_lily', label: 'bf_lily（英式女声）' },
  { sid: 24, id: 'bm_daniel', label: 'bm_daniel（英式男声）' },
  { sid: 25, id: 'bm_fable', label: 'bm_fable（英式男声）' },
  { sid: 26, id: 'bm_george', label: 'bm_george（英式男声）' },
  { sid: 27, id: 'bm_lewis', label: 'bm_lewis（英式男声）' },
]

export const DEFAULT_KOKORO_SID = 21

const STORAGE_KEY = 'typewords:kokoro-voice'

function isValidSid(value: number): boolean {
  return KOKORO_VOICES.some(voice => voice.sid === value)
}

function readStoredVoice(): number {
  if (typeof localStorage === 'undefined') return DEFAULT_KOKORO_SID
  try {
    const raw = Number(localStorage.getItem(STORAGE_KEY))
    return isValidSid(raw) ? raw : DEFAULT_KOKORO_SID
  } catch {
    return DEFAULT_KOKORO_SID
  }
}

const voiceSid = ref<number>(readStoredVoice())

/** 当前音色 sid（只读） */
export const desktopTtsVoice = computed(() => voiceSid.value)

export function getDesktopTtsVoice(): number {
  return voiceSid.value
}

export function setDesktopTtsVoice(next: number) {
  if (!isValidSid(next)) return
  voiceSid.value = next
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, String(next))
  } catch {
    // 隐私模式等场景写不进去，保持内存态即可
  }
}

/** 供设置页 v-model 使用的可写 computed */
export const desktopTtsVoiceModel = computed({
  get: () => voiceSid.value,
  set: (next: number) => setDesktopTtsVoice(next),
})
