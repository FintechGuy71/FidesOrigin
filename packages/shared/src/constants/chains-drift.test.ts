import { describe, it, expect } from 'vitest';
import {
  CHAIN_IDS,
  CHAIN_NAMES,
  CHAIN_CURRENCIES,
  CHAIN_EXPLORERS,
  ADDRESS_LENGTHS,
  ADDRESS_PREFIXES,
} from './index';
// 零依赖跨包断言：packages/config/src/chains.ts 没有任何 import，可按相对路径直接引入。
// packages/shared 的 tsconfig 只 include src/**/* 且 exclude **/*.test.ts，
// 因此这个 import 不会进入 tsc 构建产物（dist/ 不受影响）。
import { SUPPORTED_CHAINS } from '../../../config/src/chains';

// [AUDIT FIX 2026-12-09] findings/19 第 3 条 P2「两套链注册表分叉」的收口闸门。
// 报告给出的修法之一就是「加一个断言 CHAIN_IDS ⊇ SUPPORTED_CHAINS ids 的单元测试」。
// 这组断言能抓住报告当初抓到的同类缺陷：sepolia 曾同时缺席 ADDRESS_LENGTHS 与
// ADDRESS_PREFIXES，导致 isAddress(addr, 'sepolia') 对所有地址恒返回 false，
// 而 CHAIN_NAMES 里有它 —— 也就是「同一份常量里几张表的键集合不一致」。
describe('链注册表一致性闸门（packages/shared ↔ packages/config）', () => {
  it('SUPPORTED_CHAINS 非空（防止闸门空转）', () => {
    expect(Object.keys(SUPPORTED_CHAINS).length).toBeGreaterThan(0);
  });

  it('CHAIN_IDS 覆盖 SUPPORTED_CHAINS 的每个链，且 chain id 一致', () => {
    const problems: string[] = [];
    for (const [name, cfg] of Object.entries(SUPPORTED_CHAINS)) {
      if (!(name in CHAIN_IDS)) {
        problems.push('CHAIN_IDS 缺少 ' + name);
        continue;
      }
      if (CHAIN_IDS[name] !== cfg.id) {
        problems.push(
          'CHAIN_IDS.' + name + '=' + String(CHAIN_IDS[name]) + ' 与 config 的 ' + cfg.id + ' 不一致'
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it('CHAIN_IDS 不含非正数哨兵（非 EVM 链必须用 null）', () => {
    const bad = Object.entries(CHAIN_IDS)
      .filter(([, id]) => typeof id === 'number' && id <= 0)
      .map(([name, id]) => name + '=' + String(id));
    expect(bad).toEqual([]);
  });

  it('展示/地址表的键集合必须彼此完全一致（sepolia 类回归闸门）', () => {
    const base = Object.keys(CHAIN_NAMES).sort();
    const tables: Array<[string, Record<string, unknown>]> = [
      ['CHAIN_CURRENCIES', CHAIN_CURRENCIES],
      ['CHAIN_EXPLORERS', CHAIN_EXPLORERS],
      ['ADDRESS_LENGTHS', ADDRESS_LENGTHS],
      ['ADDRESS_PREFIXES', ADDRESS_PREFIXES],
    ];
    for (const [label, table] of tables) {
      expect(Object.keys(table).sort(), label + ' 的键集合与 CHAIN_NAMES 不一致').toEqual(base);
    }
  });

  it('CHAIN_IDS 必须覆盖所有展示/地址表的键', () => {
    const missing = Object.keys(CHAIN_NAMES).filter((k) => !(k in CHAIN_IDS));
    expect(missing).toEqual([]);
  });

  it('EVM 链的地址约束必须是 42 长度 + 0x 前缀', () => {
    const problems: string[] = [];
    for (const name of Object.keys(CHAIN_NAMES)) {
      const id = CHAIN_IDS[name];
      if (typeof id !== 'number') continue; // 非 EVM 链（null）不适用
      const len = ADDRESS_LENGTHS[name];
      const pre = ADDRESS_PREFIXES[name];
      if (!len || len.min !== 42 || len.max !== 42) {
        problems.push(name + ': ADDRESS_LENGTHS 应为 {min:42,max:42}');
      }
      if (!pre || pre.length !== 1 || pre[0] !== '0x') {
        problems.push(name + ': ADDRESS_PREFIXES 应为 [\'0x\']');
      }
    }
    expect(problems).toEqual([]);
  });
});
