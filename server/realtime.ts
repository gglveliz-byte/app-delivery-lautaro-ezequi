import { randomUUID } from "node:crypto";
import pg from "pg";
import { env } from "./lib/env";
import { publishLocal } from "./events";

// Puente SSE multiinstancia mediante PostgreSQL LISTEN/NOTIFY:
// cada instancia escucha las notificaciones de las demás y las reenvía a sus clientes SSE locales.
export const REALTIME_CHANNEL = "yallega_events";
const MAX_NOTIFY_BYTES = 7500;

export type ClusterEnvelope = { origin: string; channel: string; data: unknown };
export type RealtimeClusterOptions = {
  origin?: string;
  connectionString?: string;
  onEvent?: (channel: string, data: unknown) => void;
};

export class RealtimeCluster {
  readonly origin: string;
  private readonly connectionString: string;
  private readonly onEvent: (channel: string, data: unknown) => void;
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;

  constructor(options: RealtimeClusterOptions = {}) {
    this.origin = options.origin ?? randomUUID();
    this.connectionString = options.connectionString ?? env.databaseUrl;
    this.onEvent = options.onEvent ?? publishLocal;
  }

  async start(): Promise<void> {
    if (this.client) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const client = new pg.Client({ connectionString: this.connectionString });
      client.on("notification", (message) => {
        if (message.channel !== REALTIME_CHANNEL || !message.payload) return;
        try {
          const envelope = JSON.parse(message.payload) as ClusterEnvelope;
          // Cada instancia ignora sus propios eventos para no duplicar en sus clientes SSE.
          if (!envelope || typeof envelope.channel !== "string" || envelope.origin === this.origin) return;
          this.onEvent(envelope.channel, envelope.data);
        } catch (error) {
          console.warn("[realtime] notificación inválida:", (error as Error)?.message);
        }
      });
      client.on("error", (error) => {
        console.error("[realtime] error de conexión LISTEN:", error.message);
        this.client = null;
      });
      await client.connect();
      await client.query(`LISTEN ${REALTIME_CHANNEL}`);
      this.client = client;
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  /** Publica con pg_notify; las demás instancias lo reenvían a sus clientes SSE locales. */
  async publish(channel: string, data: unknown): Promise<boolean> {
    const payload = JSON.stringify({ origin: this.origin, channel, data } satisfies ClusterEnvelope);
    if (Buffer.byteLength(payload, "utf8") > MAX_NOTIFY_BYTES) {
      console.warn(`[realtime] evento demasiado grande para NOTIFY (${channel}); se entrega solo localmente.`);
      return false;
    }
    await this.start();
    if (!this.client) throw new Error("Canal de tiempo real no conectado");
    await this.client.query("SELECT pg_notify($1, $2)", [REALTIME_CHANNEL, payload]);
    return true;
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) await client.end().catch(() => {});
  }
}

let activeCluster: RealtimeCluster | null = null;

export async function startRealtimeCluster(options: RealtimeClusterOptions = {}): Promise<RealtimeCluster> {
  if (activeCluster) return activeCluster;
  const cluster = new RealtimeCluster(options);
  await cluster.start();
  activeCluster = cluster;
  return cluster;
}

export async function stopRealtimeCluster(): Promise<void> {
  const cluster = activeCluster;
  activeCluster = null;
  if (cluster) await cluster.stop();
}

export function isRealtimeClusterActive(): boolean {
  return activeCluster !== null;
}

export async function notifyCluster(channel: string, data: unknown): Promise<boolean> {
  if (!activeCluster) return false;
  return activeCluster.publish(channel, data);
}
