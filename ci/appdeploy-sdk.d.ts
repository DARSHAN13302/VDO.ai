declare module "@appdeploy/sdk" {
  export interface AppDeployContext {
    body: unknown;
    query: Record<string, string>;
    params: Record<string, string>;
    event: Record<string, unknown>;
    user?: { userId: string; email?: string; name?: string; picture?: string };
  }

  export type AppDeployMiddleware = (
    context: AppDeployContext
  ) => unknown | Promise<unknown>;

  export const ai: {
    generate(input: Record<string, unknown>): Promise<{ text?: string }>;
  };

  export const db: {
    get<T = Record<string, unknown>>(
      table: string,
      ids: string[],
      options?: { consistent?: boolean }
    ): Promise<Array<T | null | undefined>>;
    tx: {
      add(table: string, records: unknown[]): Promise<unknown[]>;
      update(
        table: string,
        updates: Array<{
          id: string;
          record: Record<string, unknown>;
          if?: Record<string, unknown>;
        }>,
        options?: { patch?: boolean }
      ): Promise<unknown[]>;
    };
    transact(operations: Array<Promise<unknown>>): Promise<unknown[]>;
  };

  export const secrets: {
    readSecret(name: string): Promise<string>;
    listSecretNames(): Promise<string[]>;
  };

  export const storage: {
    write(items: Array<{
      path: string;
      content: string;
      contentType: string;
    }>): Promise<boolean[]>;
    read(paths: string[]): Promise<Array<{ content?: string | null }>>;
    url(paths: string[]): Promise<Array<{ url?: string | null }>>;
    list(options: { prefix?: string; limit?: number }): Promise<{ paths: string[] }>;
    delete(paths: string[]): Promise<boolean[]>;
  };

  export function error(message: string, status?: number): unknown;
  export function json(data: unknown, status?: number): unknown;
  export function increment(amount: number): unknown;
  export function requireAuth(): AppDeployMiddleware;
  export function router(
    routes: Record<string, AppDeployMiddleware[]>
  ): (event: unknown) => Promise<unknown>;
}
