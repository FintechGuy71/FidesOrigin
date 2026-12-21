import express from 'express';
import { Registry, collectDefaultMetrics, Counter, Histogram, Gauge } from 'prom-client';
import { config } from './config';
import logger from './logger';
import { BlockchainPublisher } from './publisher';
import { ethers } from 'ethers';

// ── Alert Types ───────────────────────────────────────────────────────

interface AlertRule {
  name: string;
  condition: () => boolean | Promise<boolean>;
  severity: 'critical' | 'warning' | 'info';
  message: string;
}

interface WebhookPayload {
  text: string;
  severity: string;
  timestamp: string;
  service: string;
  metadata?: Record<string, unknown>;
}

// ── Monitor Server ────────────────────────────────────────────────────

export class MonitorServer {
  private app = express();
  private server?: ReturnType<typeof express.application.listen>;
  private backgroundTimers: NodeJS.Timeout[] = [];
  private backgroundTaskInFlight = new Map<string, Promise<void>>();
  private publisher: Pick<BlockchainPublisher, 'getAddress' | 'healthCheck'>;
  private registry: Registry;
  private provider: ethers.JsonRpcProvider;

  // ── Metrics ─────────────────────────────────────────────────────────
  private syncTotal: Counter;
  private syncSuccess: Counter;
  private syncFailed: Counter;
  private addressesTotal: Gauge;
  private oracleBalance: Gauge;
  private gasUsed: Histogram;
  private syncDuration: Histogram;
  private publishFailures: Counter;
  private profilesPublished: Counter;
  private pendingUpdates: Gauge;
  private dataSourceDown: Gauge;
  private oracleDeferredCount: Gauge;

  // ── State for Alerting ──────────────────────────────────────────────
  private consecutiveSyncFailures = 0;
  private alertCooldowns = new Map<string, number>();
  private alertCooldownMs = 5 * 60 * 1000; // 5 minutes
  private alertMaxCooldownEntries = 100;
  private lastGasUsed = 0;
  private webhookMaxRetries = 3;
  private webhookBaseDelayMs = 1000;

  constructor(publisher: Pick<BlockchainPublisher, 'getAddress' | 'healthCheck'>) {
    this.publisher = publisher;
    this.provider = new ethers.JsonRpcProvider(config.publisher.rpcUrl, config.publisher.chainId);
    this.registry = new Registry();
    collectDefaultMetrics({ register: this.registry });

    // Core business metrics
    this.syncTotal = new Counter({
      name: 'fides_sync_total',
      help: 'Total number of sync jobs executed',
      labelNames: ['type'],
      registers: [this.registry],
    });
    this.syncSuccess = new Counter({
      name: 'fides_sync_success',
      help: 'Number of successful sync jobs',
      labelNames: ['type'],
      registers: [this.registry],
    });
    this.syncFailed = new Counter({
      name: 'fides_sync_failed',
      help: 'Number of failed sync jobs',
      labelNames: ['type'],
      registers: [this.registry],
    });
    this.addressesTotal = new Gauge({
      name: 'fides_addresses_total',
      help: 'Total number of on-chain risk profiles',
      registers: [this.registry],
    });
    this.oracleBalance = new Gauge({
      name: 'fides_oracle_balance',
      help: 'Oracle address ETH balance',
      registers: [this.registry],
    });
    this.gasUsed = new Histogram({
      name: 'fides_gas_used',
      help: 'Gas used per sync transaction',
      buckets: [50000, 100000, 150000, 200000, 300000, 500000, 1000000],
      registers: [this.registry],
    });
    this.syncDuration = new Histogram({
      name: 'fides_sync_duration_seconds',
      help: 'Duration of sync jobs in seconds',
      labelNames: ['type'],
      buckets: [60, 300, 600, 1800, 3600],
      registers: [this.registry],
    });
    this.publishFailures = new Counter({
      name: 'fides_publish_failures_total',
      help: 'Total number of failed publish transactions',
      registers: [this.registry],
    });
    this.profilesPublished = new Counter({
      name: 'fides_profiles_published_total',
      help: 'Total number of risk profiles published',
      registers: [this.registry],
    });
    this.pendingUpdates = new Gauge({
      name: 'fides_pending_updates',
      help: 'Profiles awaiting publication in this sync round, including confirmed deferrals',
      registers: [this.registry],
    });
    this.dataSourceDown = new Gauge({
      name: 'fides_data_source_down',
      help: 'Number of data sources currently unreachable (1 = down)',
      labelNames: ['source'],
      registers: [this.registry],
    });
    this.oracleDeferredCount = new Gauge({
      name: 'fidesorigin_oracle_deferred_count',
      help: 'RiskOracle deferred request queue depth',
      registers: [this.registry],
    });

    this.setupRoutes();
  }

  // ── Routes ──────────────────────────────────────────────────────────

  /**
   * [Audit 2026-12-07 #12 P3] The monitoring endpoints disclosed env, pid,
   * uptime and the oracle balance without any authentication. They now
   * require a bearer token when MONITOR_AUTH_TOKEN is configured, and the
   * server binds to loopback by default (see config.monitor.host).
   * /health and /ready stay open: they are used by the Kubernetes probes and
   * expose no secrets.
   */
  private requireAuth(req: express.Request, res: express.Response, next: express.NextFunction): void {
    const expected = config.monitor.authToken;
    if (!expected) {
      next();
      return;
    }
    const header = req.headers.authorization || '';
    const provided = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    if (provided !== expected) {
      res.status(401).json({
        status: 'unauthorized',
        timestamp: new Date().toISOString(),
      });
      return;
    }
    next();
  }

  /** Bound an RPC read so a hanging node cannot stall the background task. */
  private async withTimeout<T>(
    promise: Promise<T>,
    label: string,
    timeoutMs: number = 15000
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`timeout after ${timeoutMs}ms: ${label}`)),
            timeoutMs
          );
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private setupRoutes(): void {
    // Prometheus metrics
    this.app.get(config.monitor.metricsPath, this.requireAuth, async (_req, res) => {
      try {
        res.set('Content-Type', this.registry.contentType);
        res.end(await this.registry.metrics());
      } catch (error) {
        res.status(500).end((error as Error).message);
      }
    });

    // Health check
    this.app.get(config.monitor.healthPath, async (_req, res) => {
      try {
        const health = await this.publisher.healthCheck();
        const status = health.healthy ? 200 : 503;
        res.status(status).json({
          status: health.healthy ? 'healthy' : 'unhealthy',
          timestamp: new Date().toISOString(),
          service: 'fidesorigin-data-publisher',
          mode: config.fatf.only ? 'fatf-only' : 'standard',
          dryRun: config.publisher.dryRun || (config.fatf.only && config.fatf.dryRun),
          readOnly: config.fatf.readOnly,
          version: process.env.npm_package_version || '1.0.0',
          pid: process.pid,
          checks: {
            publisher: health.healthy ? 'ok' : health.error,
          },
        });
      } catch (error) {
        res.status(503).json({
          status: 'unhealthy',
          error: (error as Error).message,
          timestamp: new Date().toISOString(),
          pid: process.pid,
        });
      }
    });

    // Liveness probe (for K8s). [AUDIT FIX 2026-12-09]
    // Must be BOTH dependency free AND unauthenticated:
    //   /health and /ready call publisher.healthCheck() (RPC, the on-chain
    //   ORACLE_ROLE, the Redis lock manager and the Redis subscriber), so a
    //   dependency outage would restart every replica.
    //   /status is dependency free but sits behind requireAuth, so the kubelet
    //   - which sends no credentials - gets 401 as soon as MONITOR_AUTH_TOKEN
    //   is configured, and the pod restart-loops.
    this.app.get('/live', (_req, res) => {
      res.json({
        live: true,
        service: 'fidesorigin-data-publisher',
        pid: process.pid,
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
      });
    });

    // Status endpoint
    this.app.get('/status', this.requireAuth, async (_req, res) => {
      res.json({
        service: 'fidesorigin-data-publisher',
        version: process.env.npm_package_version || '1.0.0',
        env: config.env,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      });
    });

    // Readiness probe (for K8s)
    this.app.get('/ready', async (_req, res) => {
      try {
        const health = await this.publisher.healthCheck();
        if (health.healthy) {
          res.status(200).json({ ready: true });
        } else {
          res.status(503).json({ ready: false, reason: health.error });
        }
      } catch {
        res.status(503).json({ ready: false });
      }
    });
  }

  // ── Background Tasks ────────────────────────────────────────────────

  private runBackgroundTask(name: string, task: () => Promise<void>): Promise<void> {
    const existing = this.backgroundTaskInFlight.get(name);
    if (existing) return existing;
    const operation = Promise.resolve()
      .then(task)
      .catch(error => {
        logger.error('Background task failed', { task: name, error: (error as Error).message });
      })
      .finally(() => {
        if (this.backgroundTaskInFlight.get(name) === operation) {
          this.backgroundTaskInFlight.delete(name);
        }
      });
    this.backgroundTaskInFlight.set(name, operation);
    return operation;
  }

  private startBackgroundTasks(): void {
    if (this.backgroundTimers.length > 0) return;
    this.backgroundTimers.push(setInterval(() => {
      void this.runBackgroundTask('oracle-balance', () => this.updateOracleBalance());
    }, 60000));
    this.backgroundTimers.push(setInterval(() => {
      void this.runBackgroundTask('alert-rules', () => this.evaluateAlertRules());
    }, 30000));
  }

  private async updateOracleBalance(): Promise<void> {
    try {
      const address = await this.publisher.getAddress?.();
      if (!address) return;
      const balance = await this.withTimeout(
        this.provider.getBalance(address),
        'getBalance'
      );
      this.oracleBalance.set(Number(ethers.formatEther(balance)));
    } catch (error) {
      // D1-AUDIT1-069 fix: elevate to warn level for production visibility
      logger.warn('Failed to update oracle balance', { error: (error as Error).message });
    }
  }

  // ── Alert Rules ─────────────────────────────────────────────────────

  private async evaluateAlertRules(): Promise<void> {
    const rules: AlertRule[] = [
      {
        name: 'oracle-balance-low',
        severity: 'critical',
        condition: async () => {
          const address = await this.publisher.getAddress?.();
          if (!address) return false;
          const bal = await this.withTimeout(
            this.provider.getBalance(address),
            'getBalance'
          );
          const balEth = Number(ethers.formatEther(bal));
          // Configurable threshold: mainnet needs >= 1 ETH, testnet >= 0.1 ETH
          const threshold = config.publisher.chainId === 1 ? 1.0 : 0.1;
          return balEth < threshold;
        },
        message: `Oracle ETH balance is below threshold (${config.publisher.chainId === 1 ? '1.0' : '0.1'} ETH). Please top up immediately.`,
      },
      {
        name: 'consecutive-sync-failures',
        severity: 'critical',
        condition: () => this.consecutiveSyncFailures >= 3,
        message: `Consecutive sync failures: ${this.consecutiveSyncFailures}. Check RPC connection and ORACLE_ROLE.`,
      },
      {
        name: 'data-source-unreachable',
        severity: 'warning',
        condition: async () => {
          for (const ds of config.dataSources) {
            if (!ds.enabled) continue;
            const value = await this.getMetricValue('fides_data_source_down', { source: ds.id });
            if (value === 1) return true;
          }
          return false;
        },
        message: 'One or more data sources are unreachable.',
      },
    ];

    for (const rule of rules) {
      try {
        if (await rule.condition()) {
          await this.sendAlert(rule);
        }
      } catch (error) {
        logger.debug(`Alert rule ${rule.name} evaluation failed`, { error: (error as Error).message });
      }
    }
  }

  private async sendAlert(rule: AlertRule, customMessage?: string): Promise<void> {
    const now = Date.now();
    const lastFired = this.alertCooldowns.get(rule.name) || 0;
    if (now - lastFired < this.alertCooldownMs) return; // cooldown
    this.alertCooldowns.set(rule.name, now);

    // Prevent unbounded memory growth from alertCooldowns Map
    if (this.alertCooldowns.size > this.alertMaxCooldownEntries) {
      const oldest = Array.from(this.alertCooldowns.entries())
        .sort((a, b) => a[1] - b[1])[0];
      if (oldest) this.alertCooldowns.delete(oldest[0]);
    }

    const message = customMessage ?? rule.message;

    const payload: WebhookPayload = {
      text: message,
      severity: rule.severity,
      timestamp: new Date().toISOString(),
      service: 'fidesorigin-data-publisher',
      metadata: { rule: rule.name, instance: config.cluster.instanceId },
    };

    logger.warn(`[ALERT] ${rule.name}: ${message}`, { severity: rule.severity });

    if (config.monitor.alertWebhook) {
      try {
        await this.dispatchWebhookWithRetry(payload);
      } catch (error) {
        logger.error('Failed to dispatch webhook alert after retries', { error: (error as Error).message });
      }
    }
  }

  /**
   * Dispatch webhook with exponential backoff retry.
   */
  private async dispatchWebhookWithRetry(payload: WebhookPayload): Promise<void> {
    const url = config.monitor.alertWebhook!;
    const body = this.formatPayloadForWebhook(url, payload);
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < this.webhookMaxRetries; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (resp.ok) return;
        lastError = new Error(`Webhook returned ${resp.status} ${resp.statusText}`);
      } catch (error) {
        lastError = error as Error;
      } finally {
        clearTimeout(timeout);
      }

      if (attempt < this.webhookMaxRetries - 1) {
        const delay = this.webhookBaseDelayMs * Math.pow(2, attempt);
        logger.debug(`Webhook retry ${attempt + 1}/${this.webhookMaxRetries - 1} in ${delay}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    throw lastError || new Error('Webhook dispatch failed after all retries');
  }

  /**
   * Read the current value of a Gauge metric with given labels.
   * Returns the value or 0 if not found.
   */
  private async getMetricValue(metricName: string, labels: Record<string, string>): Promise<number> {
    try {
      const metricsStr = await this.registry.getSingleMetricAsString(metricName);
      if (!metricsStr) return 0;

      // Parse the metric string to find the matching label set
      const lines = metricsStr.split('\n');
      for (const line of lines) {
        if (line.startsWith(metricName + '{')) {
          const labelMatch = Object.entries(labels).every(([k, v]) => line.includes(`${k}="${v}"`));
          if (labelMatch) {
            const valueMatch = line.match(/}\s*(\S+)$/);
            if (valueMatch) {
              const val = parseFloat(valueMatch[1]);
              return isNaN(val) ? 0 : val;
            }
          }
        }
      }
      return 0;
    } catch {
      return 0;
    }
  }

  /**
   * Format payload for Slack / Discord / DingTalk compatibility
   */
  private formatPayloadForWebhook(url: string, payload: WebhookPayload): unknown {
    const severityEmoji: Record<string, string> = {
      critical: '🔴',
      warning: '🟡',
      info: '🔵',
    };

    // Slack-compatible
    if (url.includes('hooks.slack.com')) {
      return {
        text: `${severityEmoji[payload.severity]} *FidesOrigin Alert*`,
        attachments: [{
          color: payload.severity === 'critical' ? 'danger' : payload.severity === 'warning' ? 'warning' : 'good',
          fields: [
            { title: 'Rule', value: payload.metadata?.rule as string, short: true },
            { title: 'Severity', value: payload.severity, short: true },
            { title: 'Message', value: payload.text, short: false },
            { title: 'Instance', value: payload.metadata?.instance as string, short: false },
            { title: 'Time', value: payload.timestamp, short: false },
          ],
        }],
      };
    }

    // Discord-compatible (uses same format as Slack)
    if (url.includes('discord.com') || url.includes('discordapp.com')) {
      return {
        content: `${severityEmoji[payload.severity]} **FidesOrigin Alert**`,
        embeds: [{
          color: payload.severity === 'critical' ? 0xff0000 : payload.severity === 'warning' ? 0xffaa00 : 0x00aa00,
          fields: [
            { name: 'Rule', value: payload.metadata?.rule as string, inline: true },
            { name: 'Severity', value: payload.severity, inline: true },
            { name: 'Message', value: payload.text },
            { name: 'Instance', value: payload.metadata?.instance as string },
            { name: 'Time', value: payload.timestamp },
          ],
        }],
      };
    }

    // DingTalk-compatible
    if (url.includes('oapi.dingtalk.com') || url.includes('openplatform.dingtalk.com')) {
      return {
        msgtype: 'markdown',
        markdown: {
          title: 'FidesOrigin Alert',
          text: `### ${severityEmoji[payload.severity]} FidesOrigin Alert\n` +
                `- **Rule:** ${payload.metadata?.rule}\n` +
                `- **Severity:** ${payload.severity}\n` +
                `- **Message:** ${payload.text}\n` +
                `- **Instance:** ${payload.metadata?.instance}\n` +
                `- **Time:** ${payload.timestamp}`,
        },
      };
    }

    // Generic fallback
    return payload;
  }

  // ── Public API ──────────────────────────────────────────────────────

  start(): void {
    if (!config.monitor.enabled) {
      logger.info('Monitoring disabled');
      return;
    }
    if (this.server) return;
    this.startBackgroundTasks();
    // [Audit 2026-12-07 #12 P3] Bind to loopback unless the operator opts
    // into a wider interface (MONITOR_HOST) — and then a bearer token is
    // expected as well (MONITOR_AUTH_TOKEN).
    this.server = this.app.listen(config.monitor.port, config.monitor.host, () => {
      logger.info(`Monitor server listening on ${config.monitor.host}:${config.monitor.port}`, {
        metricsPath: config.monitor.metricsPath,
        healthPath: config.monitor.healthPath,
        authenticated: Boolean(config.monitor.authToken),
      });
    });
    if (!config.monitor.authToken) {
      logger.warn(
        'Monitoring endpoints are unauthenticated; they are only exposed on the configured bind address',
        { host: config.monitor.host }
      );
    }
  }

  async stop(): Promise<void> {
    for (const timer of this.backgroundTimers) clearInterval(timer);
    this.backgroundTimers = [];
    await Promise.all([...this.backgroundTaskInFlight.values()]);

    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(forceClose);
          logger.info('Monitor server stopped');
          resolve();
        };
        const forceClose = setTimeout(() => {
          logger.warn('Monitor server close timed out; terminating remaining connections');
          server.closeAllConnections();
          finish();
        }, 5000);
        server.close(finish);
        server.closeIdleConnections();
      });
    }
  }

  recordSync(type: string, status: 'success' | 'failed', durationSec: number): void {
    this.syncTotal.inc({ type });
    this.syncDuration.observe({ type }, durationSec);
    if (status === 'success') {
      this.syncSuccess.inc({ type });
      this.consecutiveSyncFailures = 0;
    } else {
      this.syncFailed.inc({ type });
      this.consecutiveSyncFailures++;
    }
  }

  recordPublish(count: number): void {
    this.profilesPublished.inc(count);
  }

  recordFailure(count: number): void {
    this.publishFailures.inc(count);
  }

  recordGas(gas: bigint): void {
    this.lastGasUsed = Number(gas);
    this.gasUsed.observe(this.lastGasUsed);
  }

  setPendingUpdates(count: number): void {
    this.pendingUpdates.set(count);
  }

  setAddressesTotal(count: number): void {
    this.addressesTotal.set(count);
  }

  setDataSourceDown(source: string, isDown: boolean): void {
    this.dataSourceDown.set({ source }, isDown ? 1 : 0);
  }

  setOracleDeferredCount(count: number): void {
    this.oracleDeferredCount.set(count);
  }
}

export default MonitorServer;
