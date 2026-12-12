# findings/83 — 02-P3-4 重新定性：BaseFacet 的 role-admin 是死 API，建议修法会改坏已部署访问控制

（2026-12-12，主会话串行；承接 findings/80 §80.4）

## 83.1 原条目与建议

findings/02 的 02-P3-4 记「BaseFacet 暴露一个从未被强制的 role-admin 层级」，建议让 `onlyRole` 查 `roleAdmin`。
findings/80 把它列为合约 P2/P3 的 4 条 STILL_PRESENT 之一，理由是「改动会改变已部署 Diamond 的访问控制语义」。

本轮核实后结论更强：**该建议修法不能采纳**。

## 83.2 核实事实

Diamond 侧——`BaseFacet` 定义了映射与两个函数，但**全仓没有任何调用方**：

- `apps/contracts/contracts/facets/BaseFacet.sol:89` 的 `function getRoleAdmin(bytes32 role) public view returns (bytes32) {`
- `apps/contracts/contracts/facets/BaseFacet.sol:107` 的 `function _setRoleAdmin(bytes32 role, bytes32 adminRole) internal {`
- 门禁本身只查成员资格，见 `apps/contracts/contracts/facets/BaseFacet.sol:45` 的 `modifier onlyRole(bytes32 role) {`

对比之下，**其它三个合约都真的配置了层级**：

- `apps/contracts/contracts/FidesCompliance.sol:253` 的 `_setRoleAdmin(OPERATOR_ROLE, ADMIN_ROLE);        // OPERATOR 由 ADMIN 管理`
- `apps/contracts/contracts/ComplianceEngine.sol:144` 的 `_setRoleAdmin(OPERATOR_ROLE, ADMIN_ROLE);`
- `RiskRegistry` 直接用 OZ 语义，见 `apps/contracts/contracts/RiskRegistry.sol:513` 的 `) external onlyRole(getRoleAdmin(role)) {`

## 83.3 为什么建议修法是错的

因为 Diamond 从不调用 `_setRoleAdmin`，`roleAdmin[role]` 对所有角色恒为 `0x00`（即 `DEFAULT_ADMIN_ROLE`）。
此时若让 `onlyRole` 改为查 `roleAdmin`，语义会从「调用方持有该角色即可」变成「调用方必须持有 `DEFAULT_ADMIN_ROLE`」——
而 Diamond 的各个 facet 目前都只要求具体角色（如 `OPERATOR_ROLE` / `ADMIN_ROLE`），
**改完会让所有 facet 门禁只对 `DEFAULT_ADMIN_ROLE` 持有者放行，直接改坏已部署系统的访问控制**。

## 83.4 重新定性

02-P3-4 的真实性质是**死 API**，不是访问控制缺陷：

- `getRoleAdmin` 对外可读但永远返回 `0x00`，与 OZ 默认一致，不产生错误授权。
- `_setRoleAdmin` 无调用方，层级无法被配置，也就无法被误用。
- 正确处置是**标注为未接线的预留 API**（或删除，删除被本机策略禁止），而不是「强制它」。

因此合约 P2/P3 的 STILL_PRESENT 从 4 条调整为 **3 条真缺陷 + 1 条死 API**：
02-P2-7（桥跨时钟比较，已文档化）、02-P2-8（DiamondCutFacet slot 0 冲突，需 diamondCut）、02-P2-9（getDailySpent 忽略 asset 参数）仍待决策；
02-P3-4 归为死 API，不再是待修缺陷。

## 83.5 本轮交付物

- 本文件（02-P3-4 重新定性与其建议修法的证伪）
