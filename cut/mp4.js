/*
 * MP4 / MOV（iPhone の動画）の読み込みと、選んだ区間だけを再エンコードせずに書き出す処理。
 *
 * 映像・音声のデータはそのままコピーするので、画質が落ちず、iPhone でも速い。
 * 大きなファイルでもメモリに載せないよう、必要な部分だけを File.slice で読む。
 * ブラウザ（メイン・Worker）と Node（テスト用）の両方で動く。
 */
(function (root) {
  'use strict';

  // ---- バイト列の読み書き ----

  function fourcc(b, o) {
    return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  }
  function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function i32(b, o) { return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; }
  function u64(b, o) { return u32(b, o) * 4294967296 + u32(b, o + 4); }

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function be(bytesPer, values) {
    const out = new Uint8Array(bytesPer * values.length);
    const dv = new DataView(out.buffer);
    values.forEach(function (v, i) {
      if (bytesPer === 1) dv.setUint8(i, v);
      else if (bytesPer === 2) dv.setUint16(i * 2, v);
      else if (bytesPer === 4) dv.setUint32(i * 4, v >>> 0);
      else { dv.setUint32(i * 8, Math.floor(v / 4294967296)); dv.setUint32(i * 8 + 4, v >>> 0); }
    });
    return out;
  }
  const U8 = function () { return be(1, Array.from(arguments)); };
  const U16 = function () { return be(2, Array.from(arguments)); };
  const U32 = function () { return be(4, Array.from(arguments)); };
  const U64 = function () { return be(8, Array.from(arguments)); };
  function str4(s) { return new Uint8Array([s.charCodeAt(0), s.charCodeAt(1), s.charCodeAt(2), s.charCodeAt(3)]); }

  function box(type, parts) {
    const body = concat(parts);
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set(str4(type), 4);
    out.set(body, 8);
    return out;
  }
  function fullbox(type, version, flags, parts) {
    return box(type, [U8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255)].concat(parts));
  }

  // ---- 読み込み ----

  function fileReader(file) {
    return {
      size: file.size,
      read: async function (offset, length) {
        return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      },
    };
  }

  /*
   * アプリ（iOS）で写真ライブラリから受け取った動画: 端末内のファイルを URL で部分読み出し（Range）する。
   * File と同じ形（size・name・type・slice().arrayBuffer()）なので fileReader などにそのまま渡せる。
   * Worker には { remote: true, url, size, name, type } を送り、Worker 側でもう一度作る。
   */
  function urlFile(url, size, name, type) {
    const get = async function (start, end) {
      const r = await fetch(url, { headers: { Range: 'bytes=' + start + '-' + (end - 1) } });
      if (!r.ok) throw new Error('動画を読めませんでした (' + r.status + ')');
      const buf = await r.arrayBuffer();
      // 部分読み出しに応じず全体が返ってきた場合
      return r.status === 206 || buf.byteLength === end - start ? buf : buf.slice(start, end);
    };
    return {
      remote: true, url: url, size: size, name: name, type: type || 'video/quicktime',
      slice: function (start, end) { end = Math.min(end == null ? size : end, size); return { arrayBuffer: function () { return get(start, end); } }; },
      arrayBuffer: function () { return get(0, size); },
      toMessage: function () { return { remote: true, url: url, size: size, name: name, type: type }; },
    };
  }

  function children(b, start, end) {
    const out = [];
    let o = start;
    while (o + 8 <= end) {
      let size = u32(b, o);
      const type = fourcc(b, o + 4);
      let hdr = 8;
      if (size === 1) { size = u64(b, o + 8); hdr = 16; } else if (size === 0) size = end - o;
      if (size < hdr || o + size > end) break;
      out.push({ type: type, start: o, end: o + size, body: o + hdr });
      o += size;
    }
    return out;
  }
  function find(b, parent, type) {
    if (!parent) return null;
    return children(b, parent.body, parent.end).find(function (c) { return c.type === type; }) || null;
  }
  function bytesOf(b, bx) { return bx ? b.slice(bx.start, bx.end) : null; }

  async function topLevelBoxes(reader) {
    const boxes = [];
    let o = 0;
    while (o + 8 <= reader.size) {
      const h = await reader.read(o, 16);
      let size = u32(h, 0);
      const type = fourcc(h, 4);
      if (size === 1) size = u64(h, 8); else if (size === 0) size = reader.size - o;
      if (size < 8) break;
      boxes.push({ type: type, start: o, size: size });
      o += size;
    }
    return boxes;
  }

  function parseTrack(b, trak, movieTimescale) {
    const tkhd = find(b, trak, 'tkhd');
    const mdia = find(b, trak, 'mdia');
    const mdhd = find(b, mdia, 'mdhd');
    const hdlr = find(b, mdia, 'hdlr');
    const minf = find(b, mdia, 'minf');
    const stbl = find(b, minf, 'stbl');
    if (!tkhd || !mdhd || !hdlr || !stbl) return null;

    const tv = b[tkhd.body];
    const m = tkhd.body + (tv === 1 ? 52 : 40);
    const mv = b[mdhd.body];
    const timescale = u32(b, mdhd.body + (mv === 1 ? 20 : 12));
    const track = {
      id: u32(b, tkhd.body + (tv === 1 ? 20 : 12)),
      handler: fourcc(b, hdlr.body + 8),
      timescale: timescale,
      language: u16(b, mdhd.body + (mv === 1 ? 32 : 20)),
      matrix: b.slice(m, m + 36),
      widthRaw: u32(b, m + 36),
      heightRaw: u32(b, m + 40),
      hdlrBox: bytesOf(b, hdlr),
      mhdBox: bytesOf(b, find(b, minf, 'vmhd') || find(b, minf, 'smhd')),
      dinfBox: bytesOf(b, find(b, minf, 'dinf')),
      stsdBox: bytesOf(b, find(b, stbl, 'stsd')),
    };
    const stsd = find(b, stbl, 'stsd');
    track.codec = fourcc(b, stsd.body + 12);

    // 編集リスト: 先頭の空白（遅延）と、メディアの開始位置（AAC のプライミングなど）
    let delay = 0, mediaTime = 0;
    const shown = [];   // 見せる区間: p = 再生したときの時刻、r = 中身（メディア）の時刻、d = 長さ（秒）
    const elst = find(b, find(b, trak, 'edts'), 'elst');
    if (elst) {
      const ev = b[elst.body];
      const count = u32(b, elst.body + 4);
      let o = elst.body + 8;
      let at = 0, first = true;
      for (let i = 0; i < count; i++) {
        const segDur = (ev === 1 ? u64(b, o) : u32(b, o)) / movieTimescale;
        const hi = ev === 1 ? i32(b, o + 8) : 0;
        const mt = ev === 1 ? (hi < 0 ? -1 : hi * 4294967296 + u32(b, o + 12)) : i32(b, o + 4);
        o += ev === 1 ? 20 : 12;
        if (mt >= 0) {
          if (first) { mediaTime = mt; delay = at; first = false; }
          if (segDur > 0) shown.push({ p: at, r: mt / timescale, d: segDur });
        }
        at += segDur;
      }
    }
    track.offsetSec = delay - mediaTime / timescale;

    // サンプル表
    const stsz = find(b, stbl, 'stsz');
    if (!stsz) throw new Error('stz2 などの形式には対応していません');
    const constSize = u32(b, stsz.body + 4);
    const n = u32(b, stsz.body + 8);
    if (n > 8000000) throw new Error('サンプル数が多すぎます（非圧縮音声など未対応の形式）');
    const sizes = new Uint32Array(n);
    for (let i = 0; i < n; i++) sizes[i] = constSize || u32(b, stsz.body + 12 + i * 4);

    const durs = new Uint32Array(n);
    const dts = new Float64Array(n);
    const stts = find(b, stbl, 'stts');
    let s = 0, t = 0;
    for (let e = 0, cnt = u32(b, stts.body + 4); e < cnt; e++) {
      const c = u32(b, stts.body + 8 + e * 8), d = u32(b, stts.body + 12 + e * 8);
      for (let k = 0; k < c && s < n; k++, s++) { durs[s] = d; dts[s] = t; t += d; }
    }

    let cts = null;
    const ctts = find(b, stbl, 'ctts');
    if (ctts) {
      cts = new Int32Array(n);
      s = 0;
      for (let e = 0, cnt = u32(b, ctts.body + 4); e < cnt; e++) {
        const c = u32(b, ctts.body + 8 + e * 8), off = i32(b, ctts.body + 12 + e * 8);
        for (let k = 0; k < c && s < n; k++, s++) cts[s] = off;
      }
    }

    let sync = null;
    const stss = find(b, stbl, 'stss');
    if (stss) {
      sync = new Uint8Array(n);
      for (let e = 0, cnt = u32(b, stss.body + 4); e < cnt; e++) {
        const idx = u32(b, stss.body + 8 + e * 4) - 1;
        if (idx >= 0 && idx < n) sync[idx] = 1;
      }
    }

    const co = find(b, stbl, 'co64') || find(b, stbl, 'stco');
    const is64 = co.type === 'co64';
    const chunkCount = u32(b, co.body + 4);
    const chunkOffset = function (c) { return is64 ? u64(b, co.body + 8 + c * 8) : u32(b, co.body + 8 + c * 4); };
    const offsets = new Float64Array(n);
    const stsc = find(b, stbl, 'stsc');
    const entries = u32(b, stsc.body + 4);
    s = 0;
    for (let e = 0; e < entries; e++) {
      const first = u32(b, stsc.body + 8 + e * 12);
      const spc = u32(b, stsc.body + 12 + e * 12);
      const next = e + 1 < entries ? u32(b, stsc.body + 8 + (e + 1) * 12) : chunkCount + 1;
      for (let c = first; c < next && s < n; c++) {
        let off = chunkOffset(c - 1);
        for (let k = 0; k < spc && s < n; k++, s++) { offsets[s] = off; off += sizes[s]; }
      }
    }

    const times = new Float64Array(n);
    for (let i = 0; i < n; i++) times[i] = dts[i] / timescale + track.offsetSec;
    Object.assign(track, {
      count: n, sizes: sizes, offsets: offsets, durs: durs, cts: cts, sync: sync, times: times,
      duration: t / timescale,
      frameSec: n ? durs[0] / timescale : 0,
    });
    if (shown.length > 1) applyEdits(track, dts, shown);
    return track;
  }

  /* 編集リストに区間が 2 つ以上ある動画（このアプリで切り出した動画・つなぎ編集した動画）。
     区間のあいだには見せないコマが残っているので、中身の時刻をそのまま使うと、つなぎ目のたびに時刻が後ろへずれる。
     times・cts は再生したときの時刻に直す。見せないコマは前後のコマのすき間に置き、hidden に印を付ける。
     元の時刻は書き出し（mux）で使うので raw（times・cts）と map に残す */
  function applyEdits(track, dts, shown) {
    const n = track.count, ts = track.timescale;
    for (let i = 1; i < shown.length; i++) if (shown[i].r < shown[i - 1].r) return;   // 並べ替えた編集は扱わない（今までどおり）
    const raw = new Float64Array(n), times = new Float64Array(n), hidden = new Uint8Array(n);
    const cts = track.cts ? new Int32Array(track.cts) : null;
    for (let i = 0; i < n; i++) raw[i] = dts[i] / ts;
    const half = track.frameSec / 2;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const t = raw[i] + (cts ? cts[i] / ts : 0) + half;
      while (k > 0 && t < shown[k].r) k--;   // B フレーム: 表示の順は前後する
      while (k + 1 < shown.length && t >= shown[k].r + shown[k].d) k++;
      const e = shown[k];
      if (t >= e.r && t < e.r + e.d) times[i] = raw[i] - e.r + e.p;
      else { hidden[i] = 1; if (cts) cts[i] = 0; }
    }
    const last = shown[shown.length - 1], end = last.p + last.d;
    for (let i = 0; i < n; i++) {
      if (!hidden[i]) continue;
      let j = i; while (j < n && hidden[j]) j++;
      const lo = i ? times[i - 1] : times[j] - track.frameSec, hi = j < n ? Math.max(lo, times[j]) : Math.max(lo, end);
      for (let q = i; q < j; q++) times[q] = lo + (hi - lo) * (q - i + 1) / (j - i + 1);
      i = j - 1;
    }
    // つなぎ目の B フレームで復号の時刻が前後するのを直す（表示の時刻 times + cts は変えない）
    for (let i = 1; i < n; i++) if (times[i] < times[i - 1]) { if (cts && !hidden[i]) cts[i] -= Math.round((times[i - 1] - times[i]) * ts); times[i] = times[i - 1]; }
    track.raw = { times: raw, cts: track.cts };
    track.map = shown;
    Object.assign(track, { times: times, cts: cts, hidden: hidden, offsetSec: 0, duration: end });
  }

  /* 再生したときの時刻 → 中身の時刻（書き出し用） */
  function rawTime(track, t) {
    if (!track.map) return t;
    let k = 0;
    while (k + 1 < track.map.length && t >= track.map[k + 1].p - 1e-6) k++;
    return t - track.map[k].p + track.map[k].r;
  }

  async function parse(reader) {
    const boxes = await topLevelBoxes(reader);
    const moovInfo = boxes.find(function (x) { return x.type === 'moov'; });
    if (!moovInfo) throw new Error('MP4 / MOV ファイルではありません');
    const ftypInfo = boxes.find(function (x) { return x.type === 'ftyp'; });
    const b = await reader.read(moovInfo.start, moovInfo.size);
    const moov = { type: 'moov', start: 0, end: b.length, body: 8 };
    const mvhd = find(b, moov, 'mvhd');
    const movieTimescale = u32(b, mvhd.body + (b[mvhd.body] === 1 ? 20 : 12));
    const tracks = [];
    for (const c of children(b, moov.body, moov.end)) {
      if (c.type !== 'trak') continue;
      const t = parseTrack(b, c, movieTimescale);
      if (t && t.count) tracks.push(t);
    }
    const video = tracks.find(function (t) { return t.handler === 'vide'; }) || null;
    const sounds = tracks.filter(function (t) { return t.handler === 'soun'; });
    const audio = sounds.find(function (t) { return t.codec === 'mp4a'; }) || sounds[0] || null;
    return {
      ftyp: ftypInfo ? await reader.read(ftypInfo.start, ftypInfo.size) : null,
      video: video,
      audio: audio,
      duration: video ? video.duration + Math.max(0, video.offsetSec) : 0,
    };
  }

  // ---- 音声（AAC）を ADTS 形式で取り出す。ブラウザの decodeAudioData でデコードできる ----

  function aacConfig(track) {
    const b = track.stsdBox;
    for (let o = 0; o + 4 < b.length; o++) {
      if (b[o] !== 0x65 || fourcc(b, o) !== 'esds') continue;
      let p = o + 8; // 'esds' + version/flags
      const readLen = function () {
        let len = 0;
        for (let k = 0; k < 4; k++) { const x = b[p++]; len = (len << 7) | (x & 0x7f); if (!(x & 0x80)) break; }
        return len;
      };
      if (b[p++] !== 0x03) return null;
      readLen();
      p += 2;
      const flags = b[p++];
      if (flags & 0x80) p += 2;
      if (flags & 0x40) p += 1 + b[p];
      if (flags & 0x20) p += 2;
      if (b[p++] !== 0x04) return null;
      readLen();
      p += 13;
      if (b[p++] !== 0x05) return null;
      readLen();
      let aot = b[p] >> 3;
      const freqIndex = ((b[p] & 7) << 1) | (b[p + 1] >> 7);
      const channels = (b[p + 1] >> 3) & 15;
      if (aot === 5 || aot === 29) aot = 2; // HE-AAC はベースの AAC-LC として扱う
      if (aot < 1 || aot > 4 || freqIndex > 12 || channels < 1 || channels > 7) return null;
      return { profile: aot - 1, freqIndex: freqIndex, channels: channels };
    }
    return null;
  }

  /* 位置順に並んだ [offset, length] の一覧をまとめて読む。ブラウザのファイル読み込みは1回ごとの
     待ち時間が大きいので、近くにあるものは間の不要な部分ごと1回で読み、複数を同時に読む。 */
  const MERGE_GAP = 256 * 1024, MERGE_SPAN = 8 * 1024 * 1024, PARALLEL = 6;
  async function readMany(reader, items) {
    const groups = [];
    items.forEach(function (it, k) {
      const g = groups[groups.length - 1];
      if (g && it[0] >= g.end && it[0] - g.end <= MERGE_GAP && it[0] + it[1] - g.start <= MERGE_SPAN) {
        g.end = Math.max(g.end, it[0] + it[1]);
        g.items.push(k);
      } else groups.push({ start: it[0], end: it[0] + it[1], items: [k] });
    });
    const out = new Array(items.length);
    let next = 0;
    async function work() {
      while (next < groups.length) {
        const g = groups[next++];
        const bytes = await reader.read(g.start, g.end - g.start);
        for (const k of g.items) out[k] = bytes.subarray(items[k][0] - g.start, items[k][0] - g.start + items[k][1]);
      }
    }
    const workers = [];
    for (let w = 0; w < PARALLEL; w++) workers.push(work());
    await Promise.all(workers);
    return out;
  }

  function readSamples(reader, track, i0, i1) {
    const items = [];
    for (let i = i0; i < i1; i++) items.push([track.offsets[i], track.sizes[i]]);
    return readMany(reader, items);
  }

  /* 前から順に読む用途向けに、まとめて先読みして使い回す */
  function windowReader(reader, size) {
    let cache = null, cacheStart = 0;
    return {
      size: reader.size,
      read: async function (offset, length) {
        if (length >= size) return reader.read(offset, length);
        if (!cache || offset < cacheStart || offset + length > cacheStart + cache.length) {
          cacheStart = offset;
          cache = await reader.read(offset, Math.min(size, reader.size - offset));
        }
        return cache.slice(offset - cacheStart, offset - cacheStart + length);
      },
    };
  }

  async function adts(reader, track, cfg, i0, i1) {
    const frames = await readSamples(reader, track, i0, i1);
    const parts = [];
    for (const f of frames) {
      const len = f.length + 7;
      parts.push(new Uint8Array([
        0xff, 0xf1,
        (cfg.profile << 6) | (cfg.freqIndex << 2) | (cfg.channels >> 2),
        ((cfg.channels & 3) << 6) | (len >> 11),
        (len >> 3) & 0xff,
        ((len & 7) << 5) | 0x1f,
        0xfc,
      ]), f);
    }
    return concat(parts);
  }

  // ---- 書き出し ----

  function firstGE(arr, t) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  }

  // HEVC の NAL ユニット種別（IDR・CRA などのキーフレームの種類を見分けるため）
  const HEVC_CODECS = ['hvc1', 'hev1', 'dvh1', 'dvhe'];
  const HEVC_CRA = 21, HEVC_BLA_W_LP = 16;

  function nalLengthSize(track) {
    const b = track.stsdBox;
    for (let o = 0; o + 30 < b.length; o++) {
      if (fourcc(b, o) === 'hvcC') return (b[o + 4 + 21] & 3) + 1;
    }
    return 4;
  }

  async function hevcPictureType(reader, track, i, lengthSize) {
    const b = await reader.read(track.offsets[i], Math.min(track.sizes[i], 4096));
    let o = 0;
    while (o + lengthSize < b.length) {
      let len = 0;
      for (let k = 0; k < lengthSize; k++) len = len * 256 + b[o + k];
      const type = (b[o + lengthSize] >> 1) & 0x3f;
      if (type < 32) return type; // 最初の映像 NAL（VPS/SPS/PPS/SEI は飛ばす）
      o += lengthSize + len;
    }
    return -1;
  }

  /* つなぎ目の CRA を BLA（つなぎ目用のキーフレーム）に書き換える。
     デコーダが前の区間とのフレーム順序を混同しないようにするため（NAL ヘッダ1バイトの変更）。 */
  function craToBla(b, lengthSize) {
    let o = 0;
    while (o + lengthSize < b.length) {
      let len = 0;
      for (let k = 0; k < lengthSize; k++) len = len * 256 + b[o + k];
      const h = o + lengthSize;
      if (((b[h] >> 1) & 0x3f) === HEVC_CRA) b[h] = (b[h] & 0x81) | (HEVC_BLA_W_LP << 1);
      o += lengthSize + len;
    }
  }

  function newOut(src) {
    return { src: src, sizes: [], durs: [], cts: [], sync: [], chunkOffsets: [], chunkCounts: [], time: 0, edits: [] };
  }

  /*
   * segments: [[開始秒, 終了秒], ...] を1本の動画にして writer に書き出す。
   * 再エンコードしないため、各区間の開始は直前のキーフレームまで少し早まる。
   * writer: { position, write(Uint8Array), patch(位置, Uint8Array) }
   */
  async function mux(reader, info, segments, writer, onProgress) {
    const v = info.video, a = info.audio;
    // つなぎ編集された動画では、時刻の対応が変わる所で区間を分け、中身の時刻で写す
    const pieces = !!(v.map || (a && a.map));
    const vt = v.raw ? v.raw.times : v.times, vc = v.raw ? v.raw.cts : v.cts;
    const at = a ? (a.raw ? a.raw.times : a.times) : null;
    reader = windowReader(reader, 4 * 1024 * 1024);
    // 映像データはキーフレームから次のキーフレームの手前まで（GOP 単位）コピーする（B フレームがあっても壊れない）。
    // 実際に見せる範囲は編集リストで指定するので、区間の始まりと終わりはフレーム単位で正確になる
    const pts = function (i) { return vt[i] + (vc ? vc[i] / v.timescale : 0); };
    let merged = [];
    segments.slice().sort(function (x, y) { return x[0] - y[0]; }).forEach(function (seg) {
      const last = merged[merged.length - 1];
      if (last && seg[0] <= last[1]) last[1] = Math.max(last[1], seg[1]);
      else merged.push([seg[0], seg[1]]);
    });
    if (pieces) {
      const cuts = [];
      [v, a].forEach(function (t) { if (t && t.map) t.map.forEach(function (e) { cuts.push(e.p); }); });
      cuts.sort(function (x, y) { return x - y; });
      const out = [];
      merged.forEach(function (seg) {
        let s = seg[0];
        cuts.concat([seg[1]]).forEach(function (c) {
          if (c > seg[1] || c - s < 0.02) return;   // 1 コマに満たない切れはしは次につなぐ
          // 音声と映像で中身の時刻がどれだけ違うか（shift）を区間ごとに持つ
          const r = rawTime(v, s + 1e-4) - 1e-4, shift = a ? rawTime(a, s + 1e-4) - 1e-4 - r : 0;
          out.push([r, r + c - s, shift]);
          s = c;
        });
      });
      merged = out;
    }
    const ranges = [];
    for (const seg of merged) {
      let i0 = Math.max(0, firstGE(vt, seg[0] + 1e-6) - 1);
      while (i0 > 0 && ((v.sync && !v.sync[i0]) || pts(i0) > seg[0])) i0--;
      let i1 = Math.min(v.count, firstGE(vt, seg[1]));
      if (v.sync) while (i1 < v.count && !v.sync[i1]) i1++;
      if (i1 <= i0) continue;
      const last = ranges[ranges.length - 1];
      if (!pieces && last && i0 <= last.i1) { last.i1 = Math.max(last.i1, i1); last.segs.push(seg); }
      else ranges.push({ i0: i0, i1: i1, segs: [seg], shift: seg[2] || 0 });
    }
    if (!ranges.length) throw new Error('書き出す区間がありません');

    // HEVC の CRA から始まる区間は、CRA を BLA（つなぎ目用のキーフレーム）に書き換える。
    // 直後の RASL フレーム（前の GOP を参照するので正しく表示できない）は、BLA の規格によりデコーダが表示せず、
    // 表示時刻も区間の開始より前なので編集リストでも見えない
    const splices = new Set();
    const lengthSize = nalLengthSize(v);
    if (HEVC_CODECS.indexOf(v.codec) >= 0) {
      for (const r of ranges) {
        if (await hevcPictureType(reader, v, r.i0, lengthSize) === HEVC_CRA) splices.add(r.i0);
      }
    }

    let totalBytes = 0, doneBytes = 0;
    for (const r of ranges) for (let i = r.i0; i < r.i1; i++) totalBytes += v.sizes[i];
    if (a) totalBytes *= 1.03;

    const vo = newOut(v), ao = a ? newOut(a) : null;
    const ftyp = info.ftyp || box('ftyp', [str4('qt  '), U32(0x200), str4('qt  ')]);
    await writer.write(ftyp);
    const mdatPos = writer.position;
    await writer.write(concat([U32(1), str4('mdat'), U64(0)]));

    async function writeBlock(out, idx) {
      if (!idx.length) return;
      out.chunkOffsets.push(writer.position);
      out.chunkCounts.push(idx.length);
      const src = out.src;
      let k = 0;
      while (k < idx.length) {
        const start = src.offsets[idx[k]];
        let len = src.sizes[idx[k]], m = k + 1;
        while (m < idx.length && idx[m] === idx[m - 1] + 1 && src.offsets[idx[m]] === start + len && len < 16e6) {
          len += src.sizes[idx[m]];
          m++;
        }
        const bytes = await reader.read(start, len);
        if (src === v && splices.has(idx[k])) craToBla(bytes.subarray(0, v.sizes[idx[k]]), lengthSize);
        await writer.write(bytes);
        doneBytes += len;
        k = m;
      }
      for (const i of idx) {
        out.sizes.push(src.sizes[i]);
        out.durs.push(src.durs[i]);
        const c = src.raw ? src.raw.cts : src.cts;
        if (c) out.cts.push(c[i]);
        out.sync.push(src.sync ? src.sync[i] : 1);
        out.time += src.durs[i];
      }
    }

    for (const r of ranges) {
      const vIdx = [];
      let vDur = 0;
      for (let i = r.i0; i < r.i1; i++) {
        vDur += v.durs[i];
        vIdx.push(i);
      }
      const vOutStart = vo.time, aOutStart = ao ? ao.time : 0;

      // 音声は映像と出力上の長さがずれないよう、映像の区間に合わせてサンプル数を決める
      const aIdx = [];
      if (a) {
        const vStart = vo.time / v.timescale, aStart = ao.time / a.timescale;
        const vEnd = (vo.time + vDur) / v.timescale;
        let j = firstGE(at, vt[r.i0] + r.shift + (aStart - vStart) - a.frameSec / 2);
        let aOut = aStart;
        while (j < a.count && aOut < vEnd - a.frameSec / 2) { aIdx.push(j); aOut += a.durs[j] / a.timescale; j++; }
      }

      // 約1秒ごとに映像と音声を交互に並べる（再生時の読み込みを効率よくするため）
      let pv = 0, pa = 0;
      while (pv < vIdx.length || pa < aIdx.length) {
        const tBlock = (pv < vIdx.length ? vt[vIdx[pv]] : at[aIdx[pa]] - r.shift) + 1.0;
        const vb = [], ab = [];
        while (pv < vIdx.length && vt[vIdx[pv]] < tBlock) vb.push(vIdx[pv++]);
        while (pa < aIdx.length && (at[aIdx[pa]] - r.shift < tBlock || pv >= vIdx.length)) ab.push(aIdx[pa++]);
        await writeBlock(vo, vb);
        await writeBlock(ao || newOut(v), ab);
        if (onProgress) onProgress(Math.min(1, doneBytes / totalBytes));
      }

      // 編集リスト: コピーした GOP のうち、指定した区間だけを見せる（映像と音声で同じ長さ）
      const lastI = r.i1 - 1;
      for (const seg of r.segs) {
        const start = Math.max(seg[0], pts(r.i0));
        const end = Math.min(seg[1], pts(lastI) + v.durs[lastI] / v.timescale);
        const dur = Math.round((end - start) * MOVIE_TIMESCALE);
        if (dur <= 0) continue;
        vo.edits.push([dur, vOutStart + Math.round((start - vt[r.i0]) * v.timescale)]);
        if (ao && aIdx.length) {
          ao.edits.push([dur, aOutStart + Math.max(0, Math.round((start + r.shift - at[aIdx[0]]) * a.timescale))]);
        }
      }
    }

    const mdatSize = writer.position - mdatPos;
    await writer.patch(mdatPos + 8, U64(mdatSize));
    const moov = buildMoov([vo].concat(ao ? [ao] : []));
    await writer.write(moov);
    if (onProgress) onProgress(1);
    const shown = vo.edits.reduce(function (sum, e) { return sum + e[0]; }, 0) / MOVIE_TIMESCALE;
    return { duration: shown, bytes: writer.position, ranges: ranges.length };
  }

  const MOVIE_TIMESCALE = 1000;
  const IDENTITY = U32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

  function table(entryBytes, rows, prefix) {
    const out = new Uint8Array(4 + rows.length * entryBytes);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, rows.length);
    rows.forEach(function (row, i) {
      row.forEach(function (val, k) {
        const o = 4 + i * entryBytes + k * (entryBytes / row.length);
        if (entryBytes / row.length === 8) { dv.setUint32(o, Math.floor(val / 4294967296)); dv.setUint32(o + 4, val >>> 0); }
        else dv.setUint32(o, val >>> 0);
      });
    });
    return prefix ? concat([prefix, out]) : out;
  }

  function runs(values) {
    const out = [];
    for (const val of values) {
      const last = out[out.length - 1];
      if (last && last[1] === val) last[0]++;
      else out.push([1, val]);
    }
    return out;
  }

  function buildTrak(out, trackId) {
    const src = out.src;
    const mediaDur = out.time;
    const movieDur = out.edits.length
      ? out.edits.reduce(function (sum, e) { return sum + e[0]; }, 0)
      : Math.round(mediaDur / src.timescale * MOVIE_TIMESCALE);
    const isAudio = src.handler === 'soun';

    const stbl = [src.stsdBox, fullbox('stts', 0, 0, [table(8, runs(out.durs))])];
    if (src.cts) {
      const neg = out.cts.some(function (x) { return x < 0; });
      stbl.push(fullbox('ctts', neg ? 1 : 0, 0, [table(8, runs(out.cts))]));
    }
    if (src.sync) {
      const keys = [];
      out.sync.forEach(function (s, i) { if (s) keys.push([i + 1]); });
      stbl.push(fullbox('stss', 0, 0, [table(4, keys)]));
    }
    const stsc = [];
    out.chunkCounts.forEach(function (c, i) {
      const last = stsc[stsc.length - 1];
      if (!last || last[1] !== c) stsc.push([i + 1, c, 1]);
    });
    stbl.push(fullbox('stsc', 0, 0, [table(12, stsc)]));
    const stsz = new Uint8Array(8 + out.sizes.length * 4);
    const dv = new DataView(stsz.buffer);
    dv.setUint32(4, out.sizes.length);
    out.sizes.forEach(function (s, i) { dv.setUint32(8 + i * 4, s); });
    stbl.push(fullbox('stsz', 0, 0, [stsz]));
    stbl.push(fullbox('co64', 0, 0, [table(8, out.chunkOffsets.map(function (o) { return [o]; }))]));

    const minf = [
      src.mhdBox || (isAudio ? fullbox('smhd', 0, 0, [U32(0)]) : fullbox('vmhd', 0, 1, [U16(0, 0, 0, 0)])),
      src.dinfBox || box('dinf', [fullbox('dref', 0, 0, [U32(1), fullbox('url ', 0, 1, [])])]),
      box('stbl', stbl),
    ];
    const big = mediaDur > 0xffffffff;
    const mdhd = big
      ? fullbox('mdhd', 1, 0, [U64(0, 0), U32(src.timescale), U64(mediaDur), U16(src.language, 0)])
      : fullbox('mdhd', 0, 0, [U32(0, 0, src.timescale, mediaDur), U16(src.language, 0)]);
    const trak = [
      fullbox('tkhd', 0, 3, [
        U32(0, 0, trackId, 0, movieDur), U32(0, 0),
        U16(0, 0, isAudio ? 0x0100 : 0, 0), src.matrix, U32(src.widthRaw, src.heightRaw),
      ]),
    ];
    if (out.edits.length) {
      const rows = out.edits.map(function (e) { return [e[0], e[1], 0x10000]; });
      trak.push(box('edts', [fullbox('elst', 0, 0, [table(12, rows)])]));
    }
    trak.push(box('mdia', [mdhd, src.hdlrBox, box('minf', minf)]));
    return { box: box('trak', trak), movieDur: movieDur };
  }

  function buildMoov(outs) {
    const traks = outs.map(function (o, i) { return buildTrak(o, i + 1); });
    const dur = Math.max.apply(null, traks.map(function (t) { return t.movieDur; }));
    const mvhd = fullbox('mvhd', 0, 0, [
      U32(0, 0, MOVIE_TIMESCALE, dur, 0x10000), U16(0x0100), new Uint8Array(10), IDENTITY,
      new Uint8Array(24), U32(outs.length + 1),
    ]);
    return box('moov', [mvhd].concat(traks.map(function (t) { return t.box; })));
  }

  const MP4 = {
    fileReader: fileReader, urlFile: urlFile, parse: parse, aacConfig: aacConfig, adts: adts, mux: mux, firstGE: firstGE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = MP4;
  else root.MP4 = MP4;
})(typeof self !== 'undefined' ? self : this);
