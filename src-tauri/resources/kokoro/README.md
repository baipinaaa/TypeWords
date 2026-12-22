# Kokoro 离线神经语音（Kokoro-82M，英式英语）

这个目录用于放 Kokoro-82M 的 Windows 运行时与模型文件。**仓库不提交二进制**，
`.github/workflows/release.yml` 在构建时下载解包到本目录：

- 运行时：`sherpa-onnx-v2.0.4-win-x64-shared-MD-Release.tar.bz2`
  <https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/>
- 模型：`kokoro-multi-lang-v1_0.tar.bz2`
  <https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/>

模型只保留英式英语需要的子集（只带 `lexicon-gb-en.txt`，不带中文词典/词法文件），最终结构：

```
src-tauri/resources/kokoro/
├── sherpa-onnx-offline-tts.exe
├── *.dll                          # 运行时依赖（onnxruntime 等）
├── model.onnx                     # Kokoro-82M fp32 权重（约 310MB）
├── voices.bin                     # 54 个说话人的嵌入向量
├── tokens.txt                     # 音素表
├── lexicon-gb-en.txt              # 英式英语发音词典
└── espeak-ng-data/                # OOV 音素化用的 espeak-ng 数据
```

Rust 侧（`src-tauri/src/lib.rs` 的 `kokoro_speak`）以如下参数调用：

```
sherpa-onnx-offline-tts.exe --debug=0 \
  --kokoro-model=model.onnx --kokoro-voices=voices.bin --kokoro-tokens=tokens.txt \
  --kokoro-data-dir=espeak-ng-data --kokoro-lexicon=lexicon-gb-en.txt \
  --num-threads=2 --sid=<20..27> --speed=<0.5..2.0> --output-filename=<out>.wav "<text>"
```

音色固定为 `kokoro-multi-lang-v1_0` 的 8 个英式音色：
`sid 20 bf_alice / 21 bf_emma / 22 bf_isabella / 23 bf_lily / 24 bm_daniel / 25 bm_fable / 26 bm_george / 27 bm_lewis`。

若本目录缺失或合成失败，前端会回退到 WebView2 的系统 `speechSynthesis`（英式）。
