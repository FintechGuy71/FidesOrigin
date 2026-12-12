# 38 — 根 scripts / ops 批次：findings/21 逐条定性 + 6 条修复 + 5 条新发现

- 审查单元：`scripts/`（根运维脚本），对应 `findings/21-root-scripts-ops.md` 的 9 条 P2/P3
- 日期：2026-12-09（承接 §20 的 319 条分诊，按「21 → 24 → 25」顺序推进的第一个单元）
- 范围：仅 `scripts/`；`apps/web`、`packages/ui` 不在审查范围内
- 结论：**9 条全部定性完毕** —— 2 ALREADY_FIXED / 5 FIXED / 1 PARTIAL / 1 STILL_PRESENT；
  另有 **5 条本轮新发现的缺陷（N4–N8）** 与 **1 条验证工具自身的缺陷** 一并修复

## 1. findings/21 九条逐条定性

定性方法：一律按**当前磁盘代码**取证，不采信归档里的修复标记
（findings/19 已证明「带标记 ≠ 已修」，本轮又发现报告引用的行号会随改动失效，见 §5.3）。

| # | 报告条目 | 最终状态 | 关键证据 |
|---|---|---|---|
| 1 | `--network` 空格形式不被识别 | **FIXED** | `update-subgraph-config.ts` 早已是 66 行转发 shim（两种形式都支持）；`verify-contracts.ts:121-122` 本轮改为 `argValue()` |
| 2 | `update-subgraph-config.ts` env 名 + 非原子 `.env` | **ALREADY_FIXED** | 已改 `execFileSync` 无 shell、正确传播退出码、不写 `.env` |
| 3 | `backup.sh` 四个子缺陷 | **FIXED** | 见 §3.3 |
| 4 | 看门狗 + `/tmp` PID 文件 | **FIXED** | 见 §3.2 |
| 5 | `pre-commit` 钩子 | **FIXED** | 见 §3.4 |
| 6 | 上链前无 chain-id / `getCode` 校验 | **STILL_PRESENT（未修）** | 见 §5.1 |
| 7 | 零地址进 HIGH-RISK 灰名单 | **ALREADY_FIXED（本轮取证确认）** | 见 §4 |
| 8 | `main().catch(console.error)` 假成功 | **FIXED（11 个文件）** | 见 §3.1 |
| 9 | 非原子写 / 陈旧状态 / 外部硬编码路径 | **PARTIAL（剩 2 项）** | 见 §3.6 与 §5.2 |

## 2. 本轮落盘的源文件改动（16 个）

| 文件 | 改动 |
|---|---|
| `scripts/check-balance.js` | `main().catch` → `process.exit(1)` |
| `scripts/check-balances.js` | 同上 |
| `scripts/diagnose-contracts.js` | 同上 |
| `scripts/diagnose-wallet.js` | 同上 |
| `scripts/fix-vault-permissions.js` | 同上 |
| `scripts/fix-wallet-vault-role.js` | 同上 |
| `scripts/fix-wallet-release-role.js` | 同上 |
| `scripts/update-wallet-vault.js` | 同上 |
| `scripts/test-transfer-sizes.js` | 同上（**上一轮清单遗漏**） |
| `scripts/diagnose-transfer.js` | 同上（**上一轮清单遗漏**） |
| `scripts/diagnose-quarantine.js` | 同上（**上一轮清单遗漏**） |
| `scripts/start-keeper.sh` | 整文件重写：私有 PID/日志目录、`read_pid()` 数值校验、`status`/`logs` 非 0 退出、建目录与写 PID 失败 fail-closed |
| `scripts/verify-contracts.ts` | 新增 `argValue()`（同时支持 `--network=sepolia` 与 `--network sepolia`）；两处写文件改原子写 |
| `scripts/verify-contracts.js` | 一处写文件改原子写 |
| `scripts/pre-commit` | 改 `#!/bin/bash`；`-z` + `read -r -d ''` + 进程替换；`.env` 正则改为「全拦 + 放行模板后缀」；`git diff` 失败 fail-closed |
| `scripts/backup.sh` | `umask 077`、加密默认 fail-closed、校验和对最终产物并记相对文件名、`--sse-kms-key-id` 条件传递 |

## 3. 逐条修复与证据

### 3.1 条目 8：`main().catch(console.error)` 的假成功（11 个文件）

`console.error` 只打印、退出码仍是 0 —— CI / crontab 会把失败当成成功。
统一改为（保留原缩进）：

    main().catch((error) => { console.error(error); process.exit(1); });

**上一轮只改了 8 个文件，漏了 3 个。** 本轮用 `grep 'main\(\).catch\(console\.error\);'` 复核，
发现 `test-transfer-sizes.js:73`、`diagnose-transfer.js:114`、`diagnose-quarantine.js:61`
仍是旧写法（其余 5 处命中是**注释里的缺陷说明**，不能动）。补修后该模式在 `scripts/` 内命中数为 **0**。

批量脚本 `.verify/scratch/fix-f21-catch.cjs` 实测 `TOTAL_REPLACED=8 SYNTAX_FAILS=0`；
补修的 3 个文件逐个 `countOf === 1` 预校验后 `replacements=1`。

### 3.2 条目 4：`start-keeper.sh` 的 `/tmp` PID 文件与看门狗

报告指出的两个缺陷：

1. `PIDFILE` 默认 `/tmp/fidesorigin-keeper.pid` —— `/tmp` 全局可写，任何本地用户都能预先
   占位或替换该文件，而 `stop()` 照着它 `kill`；PID 复用时会杀掉无关进程。
2. `status()` 未运行时仍返回 0 —— 看门狗的 `||` 分支永不执行。

**本轮在仓库里找到了调用方作为直接证据**（报告只给了症状）：

    # scripts/crontab.example:5
    */5 * * * * cd /root/.openclaw/workspace/fidesorigin-demo && scripts/start-keeper.sh status >/dev/null || scripts/start-keeper.sh start >/dev/null 2>&1

`status` 必须以非 0 退出，否则 keeper 崩溃后永远不会被拉起来。

本轮追加的加固见 §3.5 的 N4 / N5。最终结构复检：
`if=8 fi=8 | case=3 esac=3 | do=1 done=1 | {=7 }=7 | CRLF=0 LONE_CR=0 | OK`。

### 3.3 条目 3：`backup.sh` 四个子缺陷

| 子缺陷 | 修法 |
|---|---|
| 备份文件默认 0644 | 顶部加 `umask 077`（在 `mkdir -p` 之前），dump / `.sql.gz` / `.gpg` / `.sha256` 一律只有属主可读写 |
| 未配置口令时只打 WARNING 就继续，把**未加密**的生产库转储留在磁盘 | 改为默认 fail-closed：未设 `BACKUP_GPG_PASSPHRASE` 且未设 `BACKUP_ALLOW_UNENCRYPTED=true` 则 `exit 1` |
| 校验和对**加密前**的 `.sql.gz` 计算，随后该文件被 `rm -f` 删掉 —— 发布的校验和永远无法验证保留产物 | 改为对最终产物 `${FINAL_BACKUP}` 计算 |
| 无条件传 `--sse-kms-key-id "${BACKUP_KMS_KEY_ID:-}"`，未配置时传空串，AWS CLI 报错并在 `set -e` 下让整个备份任务失败 | 改为条件传递 |

本轮追加的修法见 §3.5 的 N6。

### 3.4 条目 5：`pre-commit` 钩子

| 子缺陷 | 修法 |
|---|---|
| `.env` 正则 `\.env$\|\.env\.` 会拦下 `.env.example` / `.env.db.example` 这类模板 | 改为「先拦下所有 `.env` 变体，再放行 `.example` / `.template` / `.sample` / `.dist` 后缀」 |
| `case` 里跳过 `*.json` —— 私钥最常出现的地方正是 ethers keystore / hardhat artifact / `deployments/*.json` / `.keeper-state.json` | 两处 `case` 都移除 `*.json` |

本轮追加的修法见 §3.5 的 N7 / N8。

### 3.5 本轮新发现的 5 条缺陷（N4–N8）

**N4 — `start-keeper.sh` 假成功（本轮改动引入的风险，必须修）**

上一轮把 `PIDFILE` 从 `/tmp` 改到仓库内私有目录时，加的是
`mkdir -p "$(dirname "$PIDFILE")" && chmod 700 ... || true`。
`|| true` 吞掉了建目录失败；脚本**没有 `set -e`**，于是 `echo $! > "$PIDFILE"` 写不进去时
**照样打印「✅ Keeper started」**。修法：建目录失败 → `exit 1`；写 PID 文件失败 →
杀掉刚起的进程并 `exit 1`。

**N5 — `start-keeper.sh` 的 `LOGFILE` 仍在 `/tmp`**

与 PID 文件同类问题，且更直接：`nohup node "$KEEPER_SCRIPT" > "$LOGFILE" 2>&1` 的重定向
**会跟随符号链接**。本地用户预先把 `/tmp/fidesorigin-keeper.log` 建成指向
`~/.ssh/authorized_keys` 的符号链接，keeper 的 stdout 就会追加进去。
修法：默认改到同一私有目录（`$RUN_DIR`），保留 `FIDES_KEEPER_LOGFILE` 覆盖；
**覆盖时不再 `chmod`**（避免把 `/var/log` 之类改成 0700）——
`chmod` 只作用于 `case "$d" in "$RUN_DIR"|"$RUN_DIR"/*)` 命中的目录。

仓库内检索：`k8s/` 与 `scripts/` 除 `start-keeper.sh` 自身外无 `fidesorigin-keeper.log` 引用，
`crontab.example` 也不涉及日志路径。
**N6 — `backup.sh` 校验和写绝对路径**

修法前的 `sha256sum "${FINAL_BACKUP}"` 写进 `.sha256` 的是 `/backups/db_….sql.gz.gpg`。
从 S3 下载到别的目录后 `sha256sum -c` 永远失败 —— 上一轮「对最终产物计算」的修复
因此**并不完整**。改为：

    ( cd "${BACKUP_DIR}" && sha256sum "$(basename "${FINAL_BACKUP}")" ) > "${CHECKSUM_FILE}"

子 shell 里的 `cd` 不影响外层 cwd；`>` 重定向在 `cd` 之前已打开（`CHECKSUM_FILE` 是绝对路径）。
仓库内没有任何脚本消费 `.sha256`（`scripts/` 内仅 `backup.sh` 自身生成与清理），改相对路径无兼容风险。

**N7 — `pre-commit` 词分割绕过（密钥可蒙混过关）**

`for file in $STAGED_FILES` 未加引号展开：文件名含空格时被拆成多个词，
`git show ":$file"` 找不到对象、`2>/dev/null` 吞掉错误、`grep` 拿到空输入返回 1，
循环体**静默跳过**。`git add "my file.js"` 里的私钥可以通过钩子。

修法：`#!/bin/sh` → `#!/bin/bash`，`git diff --cached --name-only -z` + `read -r -d ''`
+ 进程替换 `done < <(...)`。

**为什么必须是进程替换而不是管道**：`git ... | while read` 的 `while` 跑在子 shell 里，
循环体内的 `exit 1` 只退出子 shell，钩子会打印「✅ 通过」并以 0 退出 ——
把一个安全钩子变成假成功。进程替换把 stdin 接到文件描述符上，循环体留在主 shell。

同时补回 fail-closed：旧实现用 `STAGED_FILES=$(git diff ...)`，在 `set -e` 下 `git diff`
失败会中止钩子（拒绝提交）。改用进程替换后这个保护会消失，因此显式加了一道
`if ! git diff --cached --name-only -z > /dev/null 2>&1; then ... exit 1; fi`。

**N8 — `pre-commit` 的 `.env` 正则漏拦 `.env.glm52`（上一轮收紧过度的后果）**

上一轮把正则收紧成 `(^|/)\.env$|(^|/)\.env\.[A-Za-z0-9_.-]*local$`，
并在注释里断言「.gitignore 只忽略 .env / .env.local / .env.*.local」。
**该断言是错的**：根 `.gitignore` 第 121-123 行还有 `*.env.*` 与 `.env.glm52`。
收紧后的正则拦不住 `.env.glm52`（不以 `local` 结尾）。
修法：改为「全拦 + 放行模板后缀」，同时更正注释。

### 3.6 条目 9 的非原子写（3 处，已修）

报告引用的行号 `verify-contracts.js:236` / `verify-contracts.ts:322` **已失效**。
本轮重新定位到实际位置并全部改为 tmp + rename：

- `scripts/verify-contracts.js:275`（原）→ `writeFileSync(atomicTmp, ...)` + `renameSync`
- `scripts/verify-contracts.ts:364`（原）→ 同上
- `scripts/verify-contracts.ts:388`（原）→ `writeFileSync(atomicReportTmp, ...)` + `renameSync`

`node --check` exit 0；TypeScript `transpileModule` 语法诊断 0。

## 4. 条目 7：零地址 —— ALREADY_FIXED（本轮取证确认）

报告称「零地址会进 HIGH-RISK 灰名单」。上一轮只确认了「内置零地址条目已删、
`isValidEthAddress` 改走 `riskData.normalizeAddress`」，但**没有验证 `normalizeAddress`
是否拒零地址**。本轮定位到真实实现（`scripts/lib/risk-data.js`，
**不是** `data-publisher/src/address-utils.ts` 的同名函数）并读回强制执行点：

    // scripts/lib/risk-data.js:109-112
    if (isZeroAddress(address)) {
      rejected.push({ list: listName, address: item.address, kind: 'zero-address', reason: '零地址不是有效风险地址' });
      continue;
    }

`continue` 之后不会 `entries.push(...)`，零地址确定被剔除。**条目 7 判定为已修复。**

## 5. 仍未修复

### 5.1 条目 6 — 上链前无 chain-id / `getCode` 校验（STILL_PRESENT，安全类）

`quarantine-keeper.js` / `update-merkle-root-v11.js` / `update-wallet-vault.js` 在发交易前
不校验链 ID 与目标地址代码。`update-wallet-vault.js` 比报告描述更糟：硬编码
`0xF5593e26b2560b9fc71de729EA2D86F979dfd76b`、`WALLET_ADDRESS` 默认零地址
（其 `main().catch(console.error)` 已在 §3.1 修掉退出码，但硬编码与零地址默认仍在）。

**未修原因**：这些脚本会发**链上写交易**，本轮严守「不执行任何链上写操作，直到用户确认部署形态」；
改动涉及地址来源与默认值的语义，需要用户确认目标地址后才能定稿。

### 5.2 条目 9 残余两项

- `scripts/.keeper-state.json:3` 仍是 `"lastBlock": 10855874`，且该文件被提交进仓库。
  删除被本机安全策略禁止，只能标注。
- `scripts/update-nav.py:133` 仍 `base_dir = '/root/.openclaw/workspace/fidesorigin-demo/public'`
  —— 与 `crontab.example:5,7,11` 同一类外部硬编码路径。

### 5.3 报告行号失效（方法论提醒）

findings/21 引用的 `verify-contracts.js:236` / `.ts:322` 在当前文件里已指向无关代码。
后续轮次核对旧报告时，**必须先 grep 定位实际行号**，不能直接按报告行号取原文。

## 6. 本轮修掉的验证工具缺陷（`struct-sh.cjs`）

本机没有 bash，shell 脚本只能做结构化检查。上一次运行报出
`pre-commit | if=5 fi=4 | CHECK`，看上去像结构缺陷。

**读回全文后确认脚本结构完全合法**（4 个 `if`/`fi`、2 个 `case`/`esac`、2 个 `for`/`done`
全部配对），随后写了 `.verify/scratch/struct-sh2.cjs` 逐命中点打印，定位到第 5 个 `if` 来自：

    19: <_if_> echo "   Add to .gitignore if not already there."

即 **`pre-commit:19` 双引号字符串内部的 ` if `**。原计数器只跳过整行注释
（`text.split('\n').filter(l => !/^\s*#/.test(l))`），对字符串字面量无能为力。

**修法**：`struct-sh.cjs` 改为先剥离单/双引号字符串与未加引号的 `#` 注释再计数，
并在 `CHECK` 时打印每个关键字的全部命中行（便于以后自证）。修好后复跑：`STRUCT_BAD=0`。

**已知局限**（如实记录）：剥离器不解析 `$(...)` 内的嵌套引号，
`backup.sh` 的 `{`/`}` 因此从 2 变成 4（仍平衡）。大括号计数对本批脚本只是弱信号
（真正的块结构由 `if`/`fi`、`case`/`esac`、`do`/`done` 表达），未再深究。

## 7. 验证结果

| 检查 | 结果 |
|---|---|
| 16 个改动文件：行尾 / BOM / 语法 | `CHECKED=16 NOT_LF=0 LONE_CR_FILES=0 BOM_FILES=0 SYNTAX_FAILS=0` / `VERIFY_EXIT=0` |
| 三个 shell 脚本结构（修好后的计数器） | `STRUCT_BAD=0` / `STRUCT_EXIT=0` |
| `node --check`（`verify-contracts.js`） | exit 0 |
| TypeScript `transpileModule` 语法诊断（`.ts` + `.js`） | 0 |
| `main().catch(console.error);` 在 `scripts/` 的命中数 | 0（修前 11 个文件） |
| `scripts/` 相对只读快照 | `CUR=73 SNAP=62 CHANGED=48 ADDED=11 MISSING=0` |

`scripts/` 的这 48 改 + 11 新增**不在** `run-f04-verify.ps1` 的 `Count-Source` 统计范围内
（它只统计 `apps` / `packages` / `backend` / `k8s`），本轮用
`.verify/scratch/diff-scripts.cjs` 单独统计。

## 8. 部署影响（必须告知）

`backup.sh` 改为默认 fail-closed 之后，**任何未注入 `BACKUP_GPG_PASSPHRASE` 的现存定时任务
都会以 `exit 1` 失败**，而不再静默产出未加密转储。仓库内检索结果：
`k8s/`、`.github/`、`backend/`、`docs/`、根 `docker-compose.yml`、
`data-sync/docker-compose.yml`、`data-publisher/docker-compose.yml`
**均无** `backup.sh` 调用或口令注入 —— 即仓库内没有会被打断的自动化，
但**仓库外**的 crontab 需要显式设置 `BACKUP_GPG_PASSPHRASE`，
或显式接受风险设 `BACKUP_ALLOW_UNENCRYPTED=true`。

## 9. 局限

- 本机**无 bash**：三个 shell 脚本只做了结构化 + 行尾检查，**未执行**。
- 本机**无 git**：`pre-commit` 的行为（含 `#!/bin/bash` 切换与 `-z` 流式读取）
  **无法实测**，仅结构验证。若目标环境缺 bash，git 会因钩子执行失败而**拒绝提交**
  （fail-closed，不会放行密钥）。

## 10. 改动后回归验证（终审补做）

上一版归档只做了行尾 / BOM / 语法 / shell 结构检查，**没有跑 `scripts/` 自己的测试**。
终审指出后补做：

| 测试 | 结果 |
|---|---|
| `node scripts/ops-libs.test.cjs` | 13 pass / 0 fail，`EXIT=0` |
| `node scripts/seed-data.test.cjs` | 8 pass / 0 fail，`EXIT=0` |
| `node scripts/archive/archived-paths.test.cjs` | 4 pass / 0 fail，`EXIT=0` |
| `packages/shared` 全量 vitest | `VITEST_EXIT=0`（含此前新增的链注册表漂移闸门） |
| 合约全量编译 + 测试（`run-f04-verify.ps1`） | `COMPILE_EXIT=0` / `TEST_EXIT=0` / `DELTA=0` |

`ops-libs.test.cjs` 的第 4 条用例「risk-data: 非法地址与零地址被剔除且被记录」
**独立印证了 §4 的条目 7 结论**。

`run-f04-verify.ps1` 的 `Count-Source` 只统计 `apps` / `packages` / `backend` / `k8s`，
本轮 16 个改动全部在根 `scripts/`，因此该计数器的 `DELTA=0` 是**结构性必然**，
不构成对 `scripts/` 改动的回归证据 —— `scripts/` 的覆盖由上面 3 个套件提供。

计数从上一轮的 `1827` 变为 `1828`：唯一增量是
`packages/shared/src/constants/chains-drift.test.ts`（上一轮基线运行之后才创建的漂移闸门测试）。

另确认 `scripts/verify-contracts.ts:125` 的 `argValue()` 定义存在，
`:131` 用于 `--network`、`:132` 用于 `--contract`（§1 条目 1 的 FIXED 判定依据）。
