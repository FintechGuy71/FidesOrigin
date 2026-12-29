import { FidesOriginClient } from './client';
import {
  Rule,
  RuleListOptions,
  CreateRuleRequest,
  UpdateRuleRequest,
} from './types';

const EXECUTABLE_STRATEGIES = new Set([
  'reported_address',
  'high_frequency_transactions',
  'new_address',
  'large_amount_transfer',
  'sanctioned_list',
  'scam_list',
]);

function assertExecutable(request: Partial<CreateRuleRequest>): void {
  if (!request.name) throw new Error('Rule name is required');
  if (!request.rule_type) throw new Error('rule_type is required');
  if (!request.category) throw new Error('category is required');
  if (!request.condition) throw new Error('condition is required');
  if (request.conditions !== undefined || request.actions !== undefined) {
    throw new Error('Legacy conditions/actions are not executable by the backend');
  }
  /* [Audit 2026-12-07 #18 P3] 与 client.ts 的守卫保持一致：后端只对三个内置
     策略名做阈值校验（backend/app/schemas.py:285-298），自定义 name 配一个
     非空 condition 即可创建。 */
  const hasCondition =
    request.condition && typeof request.condition === 'object' && Object.keys(request.condition).length > 0;
  if (!EXECUTABLE_STRATEGIES.has(request.name) && !hasCondition) {
    throw new Error('Use a registered strategy name or provide a non-empty condition');
  }
}

/** Fluent builder for the executable FastAPI rule contract. */
export class RuleBuilder {
  private request: Partial<CreateRuleRequest> = {
    rule_type: 'PATTERN',
    category: 'custom',
    condition: {},
    priority: 50,
    risk_weight: 1,
    risk_score_impact: 50,
  };

  constructor(private client: FidesOriginClient) {}

  name(name: string): this {
    this.request.name = name;
    return this;
  }

  description(description: string): this {
    this.request.description = description;
    return this;
  }

  ruleType(ruleType: string): this {
    this.request.rule_type = ruleType;
    return this;
  }

  category(category: string): this {
    this.request.category = category;
    return this;
  }

  condition(condition: Record<string, unknown>): this {
    this.request.condition = { ...condition };
    return this;
  }

  impact(score: number): this {
    this.request.risk_score_impact = score;
    return this;
  }

  weight(weight: number): this {
    this.request.risk_weight = weight;
    return this;
  }

  priority(priority: number): this {
    this.request.priority = priority;
    return this;
  }

  async build(): Promise<Rule> {
    assertExecutable(this.request);
    return this.client.createRule(this.request as CreateRuleRequest);
  }
}

export function createRuleBuilder(client: FidesOriginClient): RuleBuilder {
  return new RuleBuilder(client);
}

/** Templates backed by real RiskEngineService strategies and the database enum. */
export const RuleTemplates = {
  flagSanctioned(priority = 100): CreateRuleRequest {
    return {
      name: 'sanctioned_list',
      description: 'OFAC/SDN official sanctions list match',
      rule_type: 'PATTERN',
      category: 'compliance',
      condition: {},
      risk_weight: 1,
      risk_score_impact: 100,
      priority,
    };
  },

  reviewScam(priority = 90): CreateRuleRequest {
    return {
      name: 'scam_list',
      description: 'Community phishing, scam and fraud intelligence match',
      rule_type: 'PATTERN',
      category: 'reputation',
      condition: {},
      risk_weight: 1,
      risk_score_impact: 75,
      priority,
    };
  },

  reviewLargeVolume(thresholdEth = 100, priority = 50): CreateRuleRequest {
    return {
      name: 'large_amount_transfer',
      description: `Review transfers above ${thresholdEth} ETH`,
      rule_type: 'THRESHOLD',
      category: 'amount',
      condition: { threshold_eth: thresholdEth },
      risk_weight: 1,
      risk_score_impact: 30,
      priority,
    };
  },

  reviewHighFrequency(maxTransactionsPerHour = 10, priority = 40): CreateRuleRequest {
    return {
      name: 'high_frequency_transactions',
      description: 'Review unusually frequent transaction activity',
      rule_type: 'THRESHOLD',
      category: 'behavior',
      condition: { max_transactions_per_hour: maxTransactionsPerHour },
      risk_weight: 1,
      risk_score_impact: 40,
      priority,
    };
  },
};

export class RulesManager {
  constructor(private client: FidesOriginClient) {}

  /** Without paging options, collect every matching page. Active rules are the default. */
  async list(options?: RuleListOptions): Promise<Rule[]> {
    return this.client.getRules(options);
  }

  async getActive(): Promise<Rule[]> {
    return (await this.list()).filter((rule) => rule.status === 'active');
  }

  async get(ruleId: string): Promise<Rule> {
    const rule = (await this.list()).find((item) => item.id === ruleId);
    if (!rule) throw new Error(`Rule not found: ${ruleId}`);
    return rule;
  }

  builder(): RuleBuilder {
    return new RuleBuilder(this.client);
  }

  async createFromTemplate(template: keyof typeof RuleTemplates, ...args: any[]): Promise<Rule> {
    const templateFn = RuleTemplates[template] as (...values: any[]) => CreateRuleRequest;
    return this.client.createRule(templateFn(...args));
  }

  async update(ruleId: string, updates: Partial<UpdateRuleRequest>): Promise<Rule> {
    return this.client.updateRule(ruleId, updates);
  }

  async activate(ruleId: string): Promise<Rule> {
    return this.client.updateRule(ruleId, { is_active: true });
  }

  async deactivate(ruleId: string): Promise<Rule> {
    return this.client.updateRule(ruleId, { is_active: false });
  }

  async delete(ruleId: string): Promise<void> {
    return this.client.deleteRule(ruleId);
  }

  /**
   * 按优先级筛选规则。
   *
   * [P1-4] 后端按 priority 升序排序（越小越优先），此前用 `>=` 会选出最不重要的规则。
   *
   * @param maxPriority - 优先级上界（数值越小越优先）
   */
  async getByPriority(maxPriority: number): Promise<Rule[]> {
    return (await this.list()).filter((rule) => rule.priority <= maxPriority);
  }

  async enableDefaults(): Promise<Rule[]> {
    return [
      await this.createFromTemplate('flagSanctioned', 100),
      await this.createFromTemplate('reviewScam', 90),
      await this.createFromTemplate('reviewLargeVolume', 100, 50),
    ];
  }
}

export * from './types';
