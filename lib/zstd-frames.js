// 多帧 zstd 解压：zlib.zstdDecompressSync 一次只解第一帧，多帧首尾相接时会静默丢后续帧
// （看起来像"日志是空的"却不报错）。这里按 RFC 8878 走帧头 + block 头算出每帧边界，逐帧
// 解压再拼接；解析异常时回退到按 magic 28 b5 2f fd 切分。Node < 22.15 没有 zstd API，返回 null。
import zlib from "node:zlib";

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function isZstdAvailable() {
  return typeof zlib.zstdDecompressSync === "function";
}

/**
 * 返回从 start 开始的 zstd 帧结束位置（不含）；无法解析返回 -1。
 * 只读头部/块头，不解压，因此对损坏帧也能安全失败。
 */
export function zstdFrameEnd(buf, start = 0) {
  if (buf.length < start + 5) return -1;
  if (!buf.subarray(start, start + 4).equals(MAGIC)) return -1;
  const fhd = buf[start + 4];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const checksumFlag = (fhd >> 2) & 1;
  const dictIdFlag = fhd & 3;
  let pos = start + 5;
  if (!singleSegment) pos += 1; // Window_Descriptor
  pos += [0, 1, 2, 4][dictIdFlag]; // Dictionary_ID
  pos += fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8; // Frame_Content_Size
  for (;;) {
    if (pos + 3 > buf.length) return -1;
    const h = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16);
    pos += 3;
    const last = h & 1;
    const type = (h >> 1) & 3;
    const size = h >>> 3;
    if (type === 0) pos += size; // Raw_Block
    else if (type === 1) pos += 1; // RLE_Block（数据只占 1 字节）
    else if (type === 2) pos += size; // Compressed_Block
    else return -1; // Reserved
    if (pos > buf.length) return -1;
    if (last) break;
  }
  if (checksumFlag) pos += 4;
  return pos <= buf.length ? pos : -1;
}

/** 按帧切分；解析失败时按 magic 回退切分（已知可用，极少数压缩负载可能误判）。 */
export function splitZstdFrames(buf) {
  const frames = [];
  let start = 0;
  while (start + 4 <= buf.length) {
    if (!buf.subarray(start, start + 4).equals(MAGIC)) {
      const next = buf.indexOf(MAGIC, start + 1);
      if (next === -1) break;
      start = next;
      continue;
    }
    const end = zstdFrameEnd(buf, start);
    if (end === -1) {
      const next = buf.indexOf(MAGIC, start + 4);
      if (next === -1) break;
      frames.push(buf.subarray(start, next));
      start = next;
      continue;
    }
    frames.push(buf.subarray(start, end));
    start = end;
  }
  return frames;
}

/** 解开多帧 zstd；Node 不支持 zstd 时返回 null。任何一帧解压失败都抛出，不静默丢弃。 */
export function decompressZstdFrames(buf) {
  if (!isZstdAvailable()) return null;
  const frames = splitZstdFrames(buf);
  if (!frames.length) return null;
  return Buffer.concat(frames.map((frame) => zlib.zstdDecompressSync(frame)));
}
