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

  declare const dbOperationBrand: unique symbol;
  export interface DbOperation<T> extends PromiseLike<T> {
    readonly [dbOperationBrand]: true;
    catch: Promise<T>["catch"];
    finally: Promise<T>["finally"];
  }

  export const db: {
    get<T = Record<string, unknown>>(
      table: string,
      ids: string[],
      options?: { consistent?: boolean }
    ): Promise<Array<T | null>>;
    list<T = Record<string, unknown>>(
      table: string,
      options?: { limit?: number; nextToken?: string; appdeploy_system_id?: boolean }
    ): Promise<{ items: Array<T & { id: string; __appdeploy_ddb_id?: string }>; nextToken?: string }>;
    delete(table: string, ids: string[]): Promise<boolean[]>;
    tx: {
      add(table: string, records: Array<Record<string, unknown>>): DbOperation<Array<string | null>>;
      update(
        table: string,
        updates: Array<{
          id: string;
          record: Record<string, unknown>;
          if?: Record<string, unknown>;
        }>,
        options?: { patch?: boolean }
      ): DbOperation<boolean[]>;
      delete(table: string, ids: string[]): DbOperation<boolean[]>;
    };
    transact<const T extends readonly DbOperation<unknown>[]>(
      operations: T
    ): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }>;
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
    read(paths: string[]): Promise<Array<{ path: string; content: string | null }>>;
    url(paths: string[]): Promise<Array<{ path: string; url: string }>>;
    list(options?: { prefix?: string; limit?: number; nextToken?: string }): Promise<{ paths: string[]; nextToken?: string }>;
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
