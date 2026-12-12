'use strict';

/**
 * scripts/lib/asn1.js
 *
 * DER/ASN.1 helpers for the AWS KMS signer path of scripts/quarantine-keeper.js.
 *
 * 原实现（直接写在 keeper 里）有两处独立的游标推进错误：
 *   1. _deriveAddressFromSPKI 在读完外层 SEQUENCE 的长度后，用「内容长度」
 *      而不是「长度字段自身占用的字节数」推进游标，于是落到了
 *      AlgorithmIdentifier 内部 —— 对真实的 AWS KMS 公钥（91 字节 P-256 SPKI）
 *      必然抛 "Invalid AlgorithmIdentifier"。
 *   2. _derToRSV 有完全相同的错误，导致 DER 签名解不出 r/s。
 *
 * 本模块把游标算术显式化：读 tag 之后只跳过「长度八位组」，
 * 再按需跳过「内容」。同时把「SPKI → 以太坊地址」「DER → 扁平 RSV」
 * 这两件事收敛到唯一实现，便于离线回归测试。
 */

const { requireDep } = require('./deps');
const { ethers } = requireDep('ethers');

const SECP256K1_N = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');

/**
 * 读取 DER 长度字段的值。
 * @param {Buffer} buf
 * @param {number} offset 长度八位组第一个字节的位置
 * @returns {number} 内容长度
 */
function readLength(buf, offset) {
  if (offset >= buf.length) throw new Error('ASN.1: length field out of range');
  const first = buf[offset];
  if ((first & 0x80) === 0) return first;
  const numBytes = first & 0x7f;
  if (numBytes === 0) throw new Error('ASN.1: indefinite length is not allowed in DER');
  if (offset + 1 + numBytes > buf.length) throw new Error('ASN.1: truncated long-form length');
  let length = 0;
  for (let i = 0; i < numBytes; i++) length = length * 256 + buf[offset + 1 + i];
  return length;
}

/**
 * 长度字段自身占用的字节数（不含 tag）。
 * @param {Buffer} buf
 * @param {number} offset 长度八位组第一个字节的位置
 * @returns {number}
 */
function lengthSize(buf, offset) {
  if (offset >= buf.length) throw new Error('ASN.1: length field out of range');
  const first = buf[offset];
  if ((first & 0x80) === 0) return 1;
  return 1 + (first & 0x7f);
}

/**
 * 解析一个 TLV 头。
 * @param {Buffer} buf
 * @param {number} offset TLV 起始位置
 * @returns {{tag:number, length:number, headerSize:number, contentOffset:number}}
 */
function readHeader(buf, offset) {
  if (offset >= buf.length) throw new Error('ASN.1: unexpected end of buffer');
  const tag = buf[offset];
  const lenSize = lengthSize(buf, offset + 1);
  const length = readLength(buf, offset + 1);
  return { tag, length, headerSize: 1 + lenSize, contentOffset: offset + 1 + lenSize };
}

/**
 * 从 SubjectPublicKeyInfo 中取出未压缩 EC 公钥（64 字节，不含 0x04 前缀）。
 * @param {Buffer|Uint8Array|string} spki
 * @returns {Buffer} 64 字节公钥
 */
function parseSpkiPublicKey(spki) {
  const buf = Buffer.isBuffer(spki) ? spki : Buffer.from(spki);

  // 外层 SEQUENCE
  const outer = readHeader(buf, 0);
  if (outer.tag !== 0x30) throw new Error('Invalid SPKI: expected SEQUENCE');
  let offset = outer.contentOffset;

  // AlgorithmIdentifier：整体跳过（游标落在其内容之后）
  const algo = readHeader(buf, offset);
  if (algo.tag !== 0x30) throw new Error('Invalid SPKI: expected AlgorithmIdentifier SEQUENCE');
  offset = algo.contentOffset + algo.length;

  // BIT STRING
  const bitString = readHeader(buf, offset);
  if (bitString.tag !== 0x03) throw new Error('Invalid SPKI: expected BIT STRING');
  offset = bitString.contentOffset;
  const unusedBits = buf[offset];
  if (unusedBits !== 0) throw new Error('Invalid SPKI: expected 0 unused bits');
  offset += 1;

  const point = buf.subarray(offset, offset + bitString.length - 1);
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error('Invalid SPKI: expected a 65-byte uncompressed EC point');
  }
  return Buffer.from(point.subarray(1));
}

/**
 * 由 64 字节未压缩公钥推导以太坊地址。
 * @param {Buffer} pubKey64
 * @returns {string} 0x + 40 hex
 */
function ethereumAddressFromPublicKey(pubKey64) {
  const bytes = Buffer.isBuffer(pubKey64) ? pubKey64 : Buffer.from(pubKey64);
  if (bytes.length !== 64) {
    throw new Error('Invalid public key: expected 64 bytes, got ' + bytes.length);
  }
  const hash = ethers.keccak256(bytes);
  return '0x' + hash.slice(-40);
}

/**
 * 解析 DER 编码的 ECDSA 签名，取出 r / s。
 * @param {Buffer|Uint8Array} derSig
 * @returns {{r: Buffer, s: Buffer}} 均为 32 字节
 */
function derToSignatureParts(derSig) {
  const buf = Buffer.isBuffer(derSig) ? derSig : Buffer.from(derSig);

  const seq = readHeader(buf, 0);
  if (seq.tag !== 0x30) throw new Error('Invalid DER: expected SEQUENCE');
  let offset = seq.contentOffset;

  const rHeader = readHeader(buf, offset);
  if (rHeader.tag !== 0x02) throw new Error('Invalid DER: expected INTEGER for r');
  offset = rHeader.contentOffset;
  let r = buf.subarray(offset, offset + rHeader.length);
  offset += rHeader.length;

  const sHeader = readHeader(buf, offset);
  if (sHeader.tag !== 0x02) throw new Error('Invalid DER: expected INTEGER for s');
  offset = sHeader.contentOffset;
  let s = buf.subarray(offset, offset + sHeader.length);

  // DER 用前导 0x00 补齐符号位
  if (r.length > 32 && r[0] === 0x00) r = r.subarray(1);
  if (s.length > 32 && s[0] === 0x00) s = s.subarray(1);

  if (r.length !== 32 || s.length !== 32) {
    throw new Error('Invalid DER: expected 32-byte r and s, got ' + r.length + '/' + s.length);
  }
  return { r: Buffer.from(r), s: Buffer.from(s) };
}

/**
 * 把 KMS 返回的 DER 签名转成 65 字节扁平签名（r || s || v）。
 *
 * s 统一归一化为低值（EIP-2），恢复 id 通过尝试 27/28 并比对恢复出的
 * 地址来确定 —— KMS 的 ECDSA 签名不带恢复位。
 *
 * @param {Buffer|Uint8Array} derSig
 * @param {string} msgHash 被签名的 32 字节摘要（0x + 64 hex）
 * @param {string} address 签名者地址（用于校验恢复出的公钥）
 * @returns {string} 0x + 130 hex（65 字节）
 */
function derToFlatSignature(derSig, msgHash, address) {
  const { r, s } = derToSignatureParts(derSig);

  const rHex = '0x' + r.toString('hex').padStart(64, '0');
  let sHex = '0x' + s.toString('hex').padStart(64, '0');

  const sVal = BigInt(sHex);
  if (sVal > SECP256K1_N / 2n) {
    sHex = '0x' + (SECP256K1_N - sVal).toString(16).padStart(64, '0');
  }

  for (let v = 27; v <= 28; v++) {
    try {
      const pubKey = ethers.SigningKey.recoverPublicKey(msgHash, { r: rHex, s: sHex, v });
      // recoverPublicKey 返回未压缩公钥（0x04 前缀 + 64 字节）
      const recovered = ethereumAddressFromPublicKey(Buffer.from(pubKey.slice(4), 'hex'));
      if (recovered.toLowerCase() === String(address).toLowerCase()) {
        return rHex + sHex.slice(2) + v.toString(16).padStart(2, '0');
      }
    } catch (_e) { /* 尝试另一个恢复 id */ }
  }
  throw new Error('Unable to determine signature recovery ID');
}

module.exports = {
  readLength,
  lengthSize,
  readHeader,
  parseSpkiPublicKey,
  ethereumAddressFromPublicKey,
  derToSignatureParts,
  derToFlatSignature,
};
