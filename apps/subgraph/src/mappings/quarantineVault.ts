import {
  FundsFrozen,
  FundsQuarantined,
  FundsReleased,
  ClaimDelayUpdated,
} from '../../generated/QuarantineVault/QuarantineVault'
import { QuarantineRecord, QuarantineRelease } from '../../generated/schema'
import { BigInt, log } from '@graphprotocol/graph-ts'

export function handleFundsFrozen(event: FundsFrozen): void {
  const id = event.params.recordId.toHexString()
  /* [AUDIT FIX 2026-09-18 R3-M10] 原对已有 recordId 新建覆盖 → 原始隔离时间
     与原因被改写丢失（审计台账失真）。已存在时只标记 frozen 状态字段。 */
  let record = QuarantineRecord.load(id)
  if (record !== null) {
    // Preserve the original quarantine evidence and add the freeze lifecycle.
    record.frozen = true
    record.frozenAt = event.block.timestamp
    record.frozenBy = event.params.by.toHexString()
    record.save()
    return
  }
  record = new QuarantineRecord(id)
  record.owner = event.params.originalOwner.toHexString()
  record.asset = event.params.token.toHexString()
  record.amount = event.params.amount
  record.reason = 'Frozen by admin'
  record.timestamp = event.block.timestamp
  record.blockNumber = event.block.number
  record.transactionHash = event.transaction.hash.toHexString()
  record.released = false
  record.frozen = true
  record.frozenAt = event.block.timestamp
  record.frozenBy = event.params.by.toHexString()
  record.expired = false
  record.save()
}

export function handleFundsQuarantined(event: FundsQuarantined): void {
  const id = event.params.recordId.toHexString()
  const record = new QuarantineRecord(id)
  record.owner = event.params.originalOwner.toHexString()
  record.asset = event.params.token.toHexString()
  record.amount = event.params.amount
  record.reason = event.params.reason
  record.timestamp = event.block.timestamp
  record.blockNumber = event.block.number
  record.transactionHash = event.transaction.hash.toHexString()
  record.released = false
  record.frozen = false
  record.expired = false
  record.save()
}

export function handleFundsReleased(event: FundsReleased): void {
  const id = event.params.recordId.toHexString()
  const record = QuarantineRecord.load(id)
  if (record) {
    record.released = true
    record.releasedAt = event.block.timestamp
    record.save()
  }

  const releaseId = event.transaction.hash.toHexString() + '-' + event.logIndex.toString()
  const release = new QuarantineRelease(releaseId)
  release.quarantineId = id
  release.owner = event.params.originalOwner.toHexString()
  release.amount = event.params.amount
  release.timestamp = event.block.timestamp
  release.blockNumber = event.block.number
  release.transactionHash = event.transaction.hash.toHexString()
  release.save()
}

export function handleClaimDelayUpdated(event: ClaimDelayUpdated): void {
  log.info('[handleClaimDelayUpdated] newDelay={}', [event.params.newDelay.toString()])
}
