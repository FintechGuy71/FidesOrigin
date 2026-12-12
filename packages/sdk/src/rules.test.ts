import { describe, expect, it } from 'vitest';
import { RulesManager, RuleBuilder, createRuleBuilder, RuleTemplates } from './rules';
import type { Rule } from './types';
// [AUDIT FIX 2026-12-08 P1] RulesManager / RuleBuilder / createRuleBuilder 的参数类型是
// ./client 里的 FidesOriginClient **类**（rules.ts:1）；./types 里另有一个同名但结构不同的
// interface（types/index.ts:647）。原先从 ./types 导入会让 tsc 报两个类型互不可赋值。
import type { FidesOriginClient } from './client';

function rule(id: string, priority: number, status: Rule['status'] = 'active'): Rule {
  return {
    id,
    name: `rule-${id}`,
    status,
    priority,
    conditions: [],
    actions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function stubClient(rules: Rule[]): FidesOriginClient {
  return {
    getRules: async () => rules,
    listRules: async () => ({ rules, total: rules.length, page: 1, limit: rules.length }),
  } as unknown as FidesOriginClient;
}

describe('RulesManager priority semantics', () => {
  // [P1-4] The backend orders rules by priority ascending ("lower = more important"),
  // so a priority filter must keep the rules that are AT MOST the given value.
  it('treats a lower priority value as more important', async () => {
    const manager = new RulesManager(stubClient([
      rule('1', 10),
      rule('2', 50),
      rule('3', 100),
    ]));

    const rules = await manager.getByPriority(50);

    expect(rules.map((item) => item.id)).toEqual(['1', '2']);
  });

  it('never selects a less important rule than requested', async () => {
    const manager = new RulesManager(stubClient([
      rule('1', 10),
      rule('2', 50),
      rule('3', 100),
    ]));

    const rules = await manager.getByPriority(10);

    expect(rules.map((item) => item.id)).toEqual(['1']);
    expect(rules.every((item) => item.priority <= 10)).toBe(true);
  });
});

describe('rule builder surface', () => {
  it('exposes the documented builder and templates', () => {
    const client = stubClient([]);
    expect(createRuleBuilder(client)).toBeInstanceOf(RuleBuilder);
    expect(RuleTemplates.flagSanctioned().priority).toBe(100);
    expect(RuleTemplates.reviewScam().priority).toBe(90);
  });
});
