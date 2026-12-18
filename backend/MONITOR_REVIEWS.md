# 私有复核待办与更正通知

使用 [监测复核命令](SCREENING.md) 的同一入口。在 `backend` 目录执行 `python -m app.monitor_reviews`，从标准输入传入一条 JSON。管理员 JWT 和有效租户 API 密钥仍由运行环境私下提供。命令只查指定租户、链、资产、用途和持有人组成的单一范围。它不遍历客户，不发送邮件或网络通知，不授予交易权限。

## 查询待办

下例使用合成地址。不要将真实请求、凭据或通知内容写入共享日志。

```json
{
  "request_id": "055732c6-2f65-4703-90b8-55bde1cfec29",
  "action": "pending",
  "chain": "sepolia",
  "asset": "native",
  "address": "0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd",
  "purpose": "fund_a"
}
```

`pending` 不新增或修改复核事件，仍沿用 API 密钥的调用计数、最近使用时间和频率限制。没有未结事项时返回 `{"pending":null}`。认证失败、回执损坏、缺失必要的前序记录或无法确认更正依据时命令失败。不得把错误、超时或无响应解释为无待办。非空结果含以下字段。

| 字段 | 使用方式 |
|---|---|
| `case_id`、`event_id`、`receipt_digest` | 分别标识本案、最新回执和经服务端核验的回执摘要。办理时将最新事件 ID 用作 `expected_event_id`。 |
| `status`、`review_due_at`、`overdue` | 到达复核时限的那一刻即为逾期。未结案的后续观察无法延长时限。 |
| `escalation_required`、`overdue_event_id` | 到期且尚未记录到期升级时为待升级。记录后保留首次升级事件 ID，逾期事实继续可见。 |
| `credential_refresh_required` | 凭证状态非有效、已过有效期、检查结果超龄或时间异常。重新向受信凭证源核验，并提交新的 `observe`。 |
| `notice` | 有更正待通知时含 `notice_id`、`correction_digest`、`confirmed_at`。标识等于确认更正的事件 ID，后续观察和到期升级均保留该标识。 |
| `transaction_authorized` | 固定为 `false`。 |

## 记录升级与收取

1. 当 `escalation_required` 为真时，用同一范围提交 `escalate_due`，附新 `request_id`、最新 `expected_event_id` 和外部处置依据的 `evidence_digest`。依据用 64 位小写十六进制摘要表示。待复核或已复核的案件进入升级状态。申诉、更正、待通知和已通知案件保留原办理阶段。未到期、已结案或已完成到期升级的案件拒绝再次升级。
2. 对非空 `notice`，获授权的接收系统可用该范围和 `notice_id` 去重，在其受控存储中保存收取证据。确认收到后提交 `acknowledge_notice`，将 `request_id` 固定为该 `notice_id`，另传最新 `expected_event_id` 和收取证据的 `evidence_digest`。确认更正与确认收取使用各自的外部凭据。回执同时保留更正引用和收取依据摘要。未确认收取不能从更正状态直接结案。
3. 若响应丢失，以相同操作人、请求 ID 和完全相同输入重试，返回原回执。不得以同一请求 ID 替换证据。若有并发观察，先查 `history` 和 `pending`，确认最新事件、原通知和已记录结果。已经记录收取时不要再次通知。只有未提交成功且通知标识未变时，才使用当前事件 ID 办理。
4. 收取记录只证明经认证的操作人提交了相应摘要。真实性和外部送达由持有原始凭据的一方核对。凭证过期后仍可据实登记收取，但结案仍要求有效凭证和重新筛查。轮询及到期升级由已授权的调用方触发，此处没有部署常驻任务。

回执仍保存在原有 `monitor_review_events`。新字段为空时省略，旧 HMAC 的输入保持一致。读取旧待通知案件时，只在最近 100 条经核验的同案记录中查找原确认依据。缺失时停止并交由授权人员核对原始记录。查询校验返回区间及紧邻前序的摘要链，无法单凭数据库证明整个历史从未被截断。持有原始凭据的一方应独立留存回执摘要，以便对账。
