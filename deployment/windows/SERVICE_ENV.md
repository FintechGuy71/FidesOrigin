# `service-supervisor.cjs` — environment contract

`deployment/windows/service-supervisor.cjs` reads its whole configuration from
the environment. There is **no in-repo installer**: whatever runs it (nssm, a
Scheduled Task, a wrapper script) must export the variables below, otherwise the
supervisor exits immediately with `Missing <NAME>`.

This file is the contract. `service-env-contract.test.cjs` fails when the
supervisor starts reading a variable that is not documented here, or when a
documented variable disappears from the code — so a new variable cannot become
another undocumented "Missing X" at deploy time.

## Required — the supervisor refuses to start without these

| Variable | Meaning |
| --- | --- |
| `SERVICE_NAME` | Logical service name. Used in log lines, the state file and the singleton lock. |
| `SERVICE_EXECUTABLE` | Executable to spawn (for example `node`). |
| `SERVICE_CWD` | Working directory of the child process. |
| `SERVICE_STATE_FILE` | Path of the JSON state file. The singleton lock is `<STATE_FILE>.lock`. |
| `SERVICE_LOG_FILE` | The supervisor's own log (redacted). |
| `SERVICE_OUTPUT_LOG` | The child's stdout/stderr, appended after redaction. |

## Optional

| Variable | Default | Meaning |
| --- | --- | --- |
| `SERVICE_ARGS` | — | Child arguments, `|`-separated — a Windows-safe alternative to JSON quoting in CMD. Takes precedence over `SERVICE_ARGS_JSON`. |
| `SERVICE_ARGS_JSON` | `[]` | Child arguments as a JSON array. Used only when `SERVICE_ARGS` is unset. |
| `SERVICE_HEALTH_URL` | empty | HTTP(S) health endpoint. When empty the Redis CLI probe is used; when both are empty no health check runs. |
| `SERVICE_REDIS_CLI` | empty | Path to redis-cli, used when `SERVICE_HEALTH_URL` is unset. |
| `SERVICE_HEALTH_PID_FIELD` | `pid` | JSON field in the health response that must equal the supervised child's PID. Set it to an empty string to disable the guard — only when the endpoint cannot report a PID. |
| `ALERT_WEBHOOK_URL` | empty | Webhook that receives supervisor alerts. Nothing is sent when empty. |

## Install (nssm) — template, adjust the paths

```powershell
# Nothing below is committed as a service definition: the service name,
# account and paths are deployment specific.
nssm install FidesOriginPublisher node "C:\path\to\data-publisher\dist\src\index.js"
nssm set FidesOriginPublisher AppDirectory "C:\path\to\repo"
nssm set FidesOriginPublisher AppEnvironmentExtra `
  SERVICE_NAME=publisher `
  SERVICE_EXECUTABLE=node `
  SERVICE_CWD=C:\path\to\repo `
  SERVICE_STATE_FILE=C:\path\to\state\publisher.json `
  SERVICE_LOG_FILE=C:\path\to\logs\publisher-supervisor.log `
  SERVICE_OUTPUT_LOG=C:\path\to\logs\publisher-output.log `
  SERVICE_HEALTH_URL=http://127.0.0.1:9090/health
nssm set FidesOriginPublisher AppStdout NUL
nssm set FidesOriginPublisher AppStderr NUL
nssm start FidesOriginPublisher
```

The supervisor writes its own log and output log, so nssm's own stdout/stderr
redirection is pointed at NUL on purpose.

## Notes

- `SERVICE_HEALTH_PID_FIELD` defaults to `pid` because the publisher's `/health`
  response already contains `pid` (`data-publisher/src/monitor.ts`). Without the
  guard a stale process still holding the health port can satisfy the supervisor
  after a restart.
- The health endpoint must be reachable **from the supervisor process**; the
  supervisor does not bind or proxy anything itself.
