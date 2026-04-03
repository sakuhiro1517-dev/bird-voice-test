/**
 * AVIAN AUDIO LAB — script.js
 * ブラウザ完結型 鳥類音声前処理ツール
 *
 * 処理フロー:
 *  1. ファイル読み込み (File API)
 *  2. ノイズフィルタ (Web Audio API: BiquadFilterNode)
 *  3. セグメント検出 (Web Audio API + 振幅解析)
 *  4. WAV書き出し (カスタムエンコーダ)
 *  5. 可視化 (WaveSurfer.js + Spectrogram plugin)
 *  6. PNG/WAV保存
 *
 * ※ ffmpeg.wasm はCOI (Cross-Origin Isolation) が必要なため、
 *    GitHub Pages環境ではcoi-serviceworker.jsで代替します。
 *    セグメント検出はWeb Audio APIのAnalyserNodeを使用した純粋JS実装です。
 */

'use strict';

// ══════════════════════════════════════════════════════════════════════
// ServiceWorker (COI) 登録
// ══════════════════════════════════════════════════════════════════════
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./coi-serviceworker.js')
    .then(() => log('info', 'ServiceWorker (COI) 登録完了'))
    .catch(e => log('warn', `ServiceWorker 登録失敗: ${e.message}`));
}

// ══════════════════════════════════════════════════════════════════════
// DOM References
// ══════════════════════════════════════════════════════════════════════
const $ = id => document.getElementById(id);

const dropZone       = $('dropZone');
const fileInput      = $('fileInput');
const fileList       = $('fileList');
const btnProcess     = $('btnProcess');
const panelLog       = $('panelLog');
const logBox         = $('logBox');
const progressBar    = $('progressBar');
const panelResults   = $('panelResults');
const segmentsGrid   = $('segmentsGrid');
const resultsSummary = $('resultsSummary');
const statusDot      = $('statusDot');
const statusText     = $('statusText');
const template       = $('segmentCardTemplate');

// ── slider bindings ──
const sliders = [
  { id: 'hpfFreq',       suffix: ' Hz',   out: 'hpfFreqVal'   },
  { id: 'lpfFreq',       suffix: ' Hz',   out: 'lpfFreqVal'   },
  { id: 'filterQ',       suffix: '',      out: 'filterQVal'   },
  { id: 'silenceThresh', suffix: ' dBFS', out: 'silenceThreshVal' },
  { id: 'minSegLen',     suffix: ' s',    out: 'minSegLenVal',  dec: 1 },
  { id: 'maxSegLen',     suffix: ' s',    out: 'maxSegLenVal'   },
  { id: 'silenceMargin', suffix: ' s',    out: 'silenceMarginVal', dec: 1 },
];
sliders.forEach(({ id, suffix, out, dec }) => {
  const el = $(id), outEl = $(out);
  const fmt = v => dec !== undefined ? parseFloat(v).toFixed(dec) + suffix : v + suffix;
  outEl.value = fmt(el.value);
  el.addEventListener('input', () => { outEl.value = fmt(el.value); });
});

// ══════════════════════════════════════════════════════════════════════
// State
// ══════════════════════════════════════════════════════════════════════
let loadedFiles = [];          // { file, name }[]
let segments    = [];          // { name, audioBuffer, duration }[]
let waveSurfers = [];          // WaveSurfer instances

// ══════════════════════════════════════════════════════════════════════
// Status helpers
// ══════════════════════════════════════════════════════════════════════
function setStatus(state, text) {
  statusDot.className = 'status-dot ' + state;
  statusText.textContent = text;
}

function log(type, msg) {
  const line = document.createElement('span');
  line.className = `log-line ${type}`;
  const ts = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  line.textContent = `[${ts}] ${msg}`;
  logBox.appendChild(line);
  logBox.scrollTop = logBox.scrollHeight;
}

function setProgress(pct) {
  progressBar.style.width = Math.min(100, Math.max(0, pct)) + '%';
}

// ══════════════════════════════════════════════════════════════════════
// Drag & Drop / File Input
// ══════════════════════════════════════════════════════════════════════
['dragenter','dragover'].forEach(ev =>
  dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.add('dragover'); })
);
['dragleave','drop'].forEach(ev =>
  dropZone.addEventListener(ev, () => dropZone.classList.remove('dragover'))
);

dropZone.addEventListener('drop', e => {
  e.preventDefault();
  handleFiles([...e.dataTransfer.files]);
});

dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  handleFiles([...fileInput.files]);
  fileInput.value = '';
});

function handleFiles(files) {
  const valid = files.filter(f => /\.(wav|mp3)$/i.test(f.name));
  if (!valid.length) { alert('WAV または MP3 ファイルを選択してください。'); return; }
  valid.forEach(file => {
    if (loadedFiles.find(f => f.name === file.name)) return;
    loadedFiles.push({ file, name: file.name });
    renderFileItem(file);
  });
  updateProcessBtn();
  setStatus('ready', `${loadedFiles.length} ファイル 読み込み済`);
}

function renderFileItem(file) {
  const item = document.createElement('div');
  item.className = 'file-item';
  item.dataset.name = file.name;
  item.innerHTML = `
    <span class="file-item-icon">♪</span>
    <span class="file-item-name" title="${file.name}">${file.name}</span>
    <span class="file-item-size">${formatSize(file.size)}</span>
    <button class="file-item-remove" title="削除">✕</button>
  `;
  item.querySelector('.file-item-remove').addEventListener('click', () => {
    loadedFiles = loadedFiles.filter(f => f.name !== file.name);
    item.remove();
    updateProcessBtn();
  });
  fileList.appendChild(item);
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function updateProcessBtn() {
  btnProcess.disabled = loadedFiles.length === 0;
}

// ══════════════════════════════════════════════════════════════════════
// Main Processing Pipeline
// ══════════════════════════════════════════════════════════════════════
btnProcess.addEventListener('click', async () => {
  if (!loadedFiles.length) return;

  // reset
  segments.forEach(s => { /* cleanup */ });
  segments = [];
  waveSurfers.forEach(ws => { try { ws.destroy(); } catch(_) {} });
  waveSurfers = [];
  segmentsGrid.innerHTML = '';
  panelResults.style.display = 'none';
  panelLog.style.display = 'block';
  logBox.innerHTML = '';
  setProgress(0);
  btnProcess.disabled = true;
  setStatus('busy', '処理中...');

  const params = getParams();
  log('info', `処理開始: ${loadedFiles.length} ファイル`);
  log('info', `フィルタ設定: HPF=${params.hpfFreq}Hz, LPF=${params.lpfFreq}Hz, Q=${params.filterQ}`);
  log('info', `分割設定: 無音閾値=${params.silenceThresh}dBFS, 最小=${params.minSegLen}s, 最大=${params.maxSegLen}s`);

  try {
    let totalFiles = loadedFiles.length;
    for (let i = 0; i < totalFiles; i++) {
      const { file, name } = loadedFiles[i];
      log('info', `[${i+1}/${totalFiles}] デコード中: ${name}`);
      setProgress((i / totalFiles) * 40);

      const arrayBuffer = await file.arrayBuffer();
      const audioCtx = new AudioContext();
      let audioBuffer;
      try {
        audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
      } catch(e) {
        log('error', `デコード失敗: ${name} — ${e.message}`);
        await audioCtx.close();
        continue;
      }
      log('ok', `  デコード完了: ${audioBuffer.duration.toFixed(2)}s, ${audioBuffer.sampleRate}Hz, ${audioBuffer.numberOfChannels}ch`);

      // ── フィルタ適用 ──
      log('info', `  ノイズフィルタ適用中...`);
      const filteredBuffer = await applyFilters(audioCtx, audioBuffer, params);
      log('ok', `  フィルタ完了`);
      setProgress((i / totalFiles) * 40 + 15);

      // ── セグメント検出 ──
      log('info', `  無音区間を解析中...`);
      const segs = detectSegments(filteredBuffer, params);
      log('ok', `  セグメント検出: ${segs.length} 区間`);
      setProgress((i / totalFiles) * 40 + 30);

      // ── セグメント切り出し ──
      for (let j = 0; j < segs.length; j++) {
        const { start, end } = segs[j];
        const segBuf = sliceAudioBuffer(filteredBuffer, start, end);
        const segName = `${name.replace(/\.[^.]+$/, '')}_seg${String(j+1).padStart(3,'0')}.wav`;
        segments.push({ name: segName, audioBuffer: segBuf, duration: end - start, sourceFile: name });
        log('ok', `  › ${segName}: ${start.toFixed(2)}s – ${end.toFixed(2)}s (${(end-start).toFixed(2)}s)`);
      }

      if (segs.length === 0) {
        log('warn', `  音声区間が検出されませんでした（閾値を下げてみてください）`);
      }

      await audioCtx.close();
    }

    setProgress(80);
    log('info', `波形・スペクトログラム レンダリング中...`);
    await renderResults();
    setProgress(100);
    log('ok', `処理完了: 合計 ${segments.length} セグメント`);
    setStatus('ready', `完了 — ${segments.length} セグメント`);

  } catch (err) {
    log('error', `エラー: ${err.message}`);
    console.error(err);
    setStatus('error', 'エラー発生');
  }

  btnProcess.disabled = false;
  updateProcessBtn();
});

// ══════════════════════════════════════════════════════════════════════
// Parameter getter
// ══════════════════════════════════════════════════════════════════════
function getParams() {
  return {
    hpfFreq:       parseFloat($('hpfFreq').value),
    lpfFreq:       parseFloat($('lpfFreq').value),
    filterQ:       parseFloat($('filterQ').value),
    silenceThresh: parseFloat($('silenceThresh').value),
    minSegLen:     parseFloat($('minSegLen').value),
    maxSegLen:     parseFloat($('maxSegLen').value),
    silenceMargin: parseFloat($('silenceMargin').value),
  };
}

// ══════════════════════════════════════════════════════════════════════
// Audio Filters (Web Audio API オフラインレンダリング)
// ══════════════════════════════════════════════════════════════════════
async function applyFilters(audioCtx, buffer, params) {
  const { hpfFreq, lpfFreq, filterQ } = params;
  const { sampleRate, numberOfChannels, length } = buffer;

  const offlineCtx = new OfflineAudioContext(
    numberOfChannels, length, sampleRate
  );

  const source = offlineCtx.createBufferSource();
  source.buffer = buffer;

  // High-pass filter
  const hpf = offlineCtx.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = hpfFreq;
  hpf.Q.value = filterQ;

  // Low-pass filter
  const lpf = offlineCtx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.frequency.value = lpfFreq;
  lpf.Q.value = filterQ;

  source.connect(hpf);
  hpf.connect(lpf);
  lpf.connect(offlineCtx.destination);
  source.start(0);

  return await offlineCtx.startRendering();
}

// ══════════════════════════════════════════════════════════════════════
// Silence Detection → Segment Extraction
// ══════════════════════════════════════════════════════════════════════
function detectSegments(buffer, params) {
  const { silenceThresh, minSegLen, maxSegLen, silenceMargin } = params;
  const { sampleRate, length } = buffer;

  // モノラルに混合してRMS計算
  const monoData = getMono(buffer);

  // ウィンドウサイズ: 50ms
  const winSize = Math.round(sampleRate * 0.05);
  const threshLinear = dbToLinear(silenceThresh);

  // RMSをウィンドウごとに計算
  const frameCount = Math.floor(length / winSize);
  const isActive = new Uint8Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    const off = i * winSize;
    for (let j = 0; j < winSize; j++) {
      const s = monoData[off + j] || 0;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / winSize);
    isActive[i] = rms >= threshLinear ? 1 : 0;
  }

  // 活性フレームをマージしてセグメントリストを生成
  const frameDur = 0.05; // 50ms per frame
  const minFrames = Math.ceil(minSegLen / frameDur);
  const segments  = [];

  let inSeg = false;
  let segStart = 0;

  for (let i = 0; i < frameCount; i++) {
    if (!inSeg && isActive[i]) {
      inSeg = true;
      segStart = i;
    } else if (inSeg && !isActive[i]) {
      // 無音が続く場合のみ終端とみなす (最低30フレーム = 1.5s の無音)
      const gapRequired = Math.ceil(0.3 / frameDur); // 300ms
      let gapLen = 0;
      let k = i;
      while (k < frameCount && !isActive[k]) { gapLen++; k++; }
      if (gapLen >= gapRequired || k >= frameCount) {
        const segLen = i - segStart;
        if (segLen >= minFrames) {
          const startSec = Math.max(0, segStart * frameDur - silenceMargin);
          const endSec   = Math.min(buffer.duration, i * frameDur + silenceMargin);
          segments.push({ start: startSec, end: endSec });
        }
        inSeg = false;
      }
    }
  }
  // 最後のセグメントを閉じる
  if (inSeg) {
    const segLen = frameCount - segStart;
    if (segLen >= minFrames) {
      const startSec = Math.max(0, segStart * frameDur - silenceMargin);
      const endSec   = buffer.duration;
      segments.push({ start: startSec, end: endSec });
    }
  }

  // maxSegLen で長すぎるセグメントを分割
  const result = [];
  for (const seg of segments) {
    let s = seg.start;
    while (s < seg.end) {
      const e = Math.min(s + maxSegLen, seg.end);
      result.push({ start: s, end: e });
      s = e;
    }
  }

  return result;
}

function getMono(buffer) {
  const ch = buffer.numberOfChannels;
  const len = buffer.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < ch; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += data[i] / ch;
  }
  return mono;
}

function dbToLinear(db) {
  return Math.pow(10, db / 20);
}

// ══════════════════════════════════════════════════════════════════════
// AudioBuffer スライス
// ══════════════════════════════════════════════════════════════════════
function sliceAudioBuffer(buffer, startSec, endSec) {
  const { sampleRate, numberOfChannels } = buffer;
  const startSample = Math.floor(startSec * sampleRate);
  const endSample   = Math.min(Math.ceil(endSec * sampleRate), buffer.length);
  const length      = endSample - startSample;

  const audioCtx = new AudioContext({ sampleRate });
  const sliced   = audioCtx.createBuffer(numberOfChannels, length, sampleRate);
  audioCtx.close();

  for (let c = 0; c < numberOfChannels; c++) {
    const src  = buffer.getChannelData(c);
    const dest = sliced.getChannelData(c);
    for (let i = 0; i < length; i++) dest[i] = src[startSample + i];
  }
  return sliced;
}

// ══════════════════════════════════════════════════════════════════════
// Render Results
// ══════════════════════════════════════════════════════════════════════
async function renderResults() {
  panelResults.style.display = 'block';
  resultsSummary.innerHTML =
    `合計 <strong>${segments.length}</strong> セグメントを検出しました。` +
    `（${loadedFiles.length} ファイル処理）`;

  const btnSaveAllPNG = $('btnSaveAllPNG');
  const btnSaveAllWAV = $('btnSaveAllWAV');
  btnSaveAllPNG.onclick = saveAllPNG;
  btnSaveAllWAV.onclick = saveAllWAV;

  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx];
    await renderSegmentCard(seg, idx);
    // yield to browser
    await new Promise(r => setTimeout(r, 10));
  }
}

async function renderSegmentCard(seg, idx) {
  const frag = template.content.cloneNode(true);
  const card = frag.querySelector('.seg-card');

  card.querySelector('.seg-filename').textContent = seg.name;
  card.querySelector('.seg-duration').textContent =
    `${seg.duration.toFixed(2)}s | ${seg.audioBuffer.sampleRate} Hz | src: ${seg.sourceFile}`;

  const waveEl = card.querySelector('.seg-waveform');
  const specEl = card.querySelector('.seg-spectrogram');

  // Assign unique IDs
  const waveId = `wave-${idx}`;
  const specId  = `spec-${idx}`;
  waveEl.id = waveId;
  specEl.id = specId;

  segmentsGrid.appendChild(frag);

  // WaveSurfer
  const blob = audioBufferToBlob(seg.audioBuffer);
  const url  = URL.createObjectURL(blob);

  const ws = WaveSurfer.create({
    container: `#${waveId}`,
    waveColor:     '#3d5c46',
    progressColor: '#7eb88a',
    cursorColor:   '#c9a84c',
    height: 64,
    barWidth: 1,
    barGap:   0,
    normalize: true,
    interact: true,
    url,
    plugins: [
      WaveSurfer.Spectrogram.create({
        container: `#${specId}`,
        labels: false,
        height: 96,
        colorMap: spectrogramColorMap(),
        splitChannels: false,
      })
    ]
  });

  waveSurfers.push(ws);
  seg.waveSurfer = ws;
  seg.blobUrl    = url;

  // Play button
  const playBtn = document.querySelector(`#${waveId}`).closest('.seg-card').querySelector('.btn-play');
  ws.on('play',   () => { playBtn.textContent = '⏸'; playBtn.classList.add('playing'); });
  ws.on('pause',  () => { playBtn.textContent = '▶'; playBtn.classList.remove('playing'); });
  ws.on('finish', () => { playBtn.textContent = '▶'; playBtn.classList.remove('playing'); });
  playBtn.addEventListener('click', () => ws.playPause());

  // PNG save
  const pngBtn = document.querySelector(`#${waveId}`).closest('.seg-card').querySelector('.btn-png');
  pngBtn.addEventListener('click', () => saveSegmentPNG(seg, idx));

  // WAV save
  const wavBtn = document.querySelector(`#${waveId}`).closest('.seg-card').querySelector('.btn-wav');
  wavBtn.addEventListener('click', () => saveSegmentWAV(seg));
}

// ══════════════════════════════════════════════════════════════════════
// Spectrogram Color Map (viridis-like)
// ══════════════════════════════════════════════════════════════════════
function spectrogramColorMap() {
  const map = [];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    // dark navy → teal → lime-green palette (field-like)
    const r = Math.round(Math.max(0, Math.min(255, 68 + t * 87  - t*t*60)));
    const g = Math.round(Math.max(0, Math.min(255, 10 + t * 180 - t*t*30)));
    const b = Math.round(Math.max(0, Math.min(255, 84 + t * 60  - t*t*120)));
    map.push([r / 255, g / 255, b / 255, 1]);
  }
  return map;
}

// ══════════════════════════════════════════════════════════════════════
// AudioBuffer → WAV Blob
// ══════════════════════════════════════════════════════════════════════
function audioBufferToBlob(buffer) {
  const wavBytes = encodeWAV(buffer);
  return new Blob([wavBytes], { type: 'audio/wav' });
}

function encodeWAV(buffer) {
  const numCh   = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const bytePerSample = 2; // 16-bit
  const dataSize = numSamples * numCh * bytePerSample;
  const ab = new ArrayBuffer(44 + dataSize);
  const view = new DataView(ab);

  function writeStr(off, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  }
  writeStr(0,  'RIFF');
  view.setUint32(4,  36 + dataSize, true);
  writeStr(8,  'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1,  true);  // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * bytePerSample, true);
  view.setUint16(32, numCh * bytePerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, buffer.getChannelData(c)[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
  }
  return ab;
}

// ══════════════════════════════════════════════════════════════════════
// Save Functions
// ══════════════════════════════════════════════════════════════════════

/** 個別 WAV 保存 */
function saveSegmentWAV(seg) {
  const blob = audioBufferToBlob(seg.audioBuffer);
  triggerDownload(URL.createObjectURL(blob), seg.name);
}

/** 個別スペクトログラム PNG 保存 */
async function saveSegmentPNG(seg, idx) {
  const specEl = document.querySelector(`#spec-${idx}`);
  if (!specEl) return;
  const canvas = specEl.querySelector('canvas');
  if (!canvas) { alert('スペクトログラムの描画が完了していません。少し待ってから再試行してください。'); return; }

  const pngData = canvas.toDataURL('image/png');
  triggerDownload(pngData, seg.name.replace('.wav', '_spec.png'));
}

/** 全スペクトログラム 一括 PNG 保存 */
async function saveAllPNG() {
  let saved = 0;
  for (let idx = 0; idx < segments.length; idx++) {
    await saveSegmentPNG(segments[idx], idx);
    saved++;
    await new Promise(r => setTimeout(r, 150)); // ブラウザの制限を回避
  }
  log('ok', `スペクトログラム PNG を ${saved} 枚 保存しました`);
}

/** 全WAV 一括保存 */
async function saveAllWAV() {
  for (const seg of segments) {
    saveSegmentWAV(seg);
    await new Promise(r => setTimeout(r, 100));
  }
  log('ok', `WAV を ${segments.length} ファイル 保存しました`);
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    // Revoke only blob URLs (not data: URLs)
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }, 1000);
}

// ══════════════════════════════════════════════════════════════════════
// Init
// ══════════════════════════════════════════════════════════════════════
(function init() {
  // Check Web Audio API support
  if (!window.AudioContext && !window.webkitAudioContext) {
    setStatus('error', 'Web Audio API 非対応ブラウザ');
    log('error', 'このブラウザはWeb Audio APIに対応していません');
    return;
  }
  if (!window.WaveSurfer) {
    setStatus('error', 'WaveSurfer.js 読み込み失敗');
    log('error', 'WaveSurfer.js の読み込みに失敗しました');
    return;
  }
  setStatus('ready', '待機中');
  log('ok', 'AVIAN AUDIO LAB 初期化完了');
  log('info', 'WAV/MP3 ファイルをドロップして処理を開始してください');
})();
