import pg from "pg";
import { repository, type Sql, type Transaction } from "./repository.ts";
import { WorkflowError } from "./types.ts";

let pool: pg.Pool | undefined;

function connection(): pg.Pool {
  if (!process.env.DATABASE_URL) throw new WorkflowError(503, "Set DATABASE_URL in .env and run the database migrations.");
  pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 8_000 });
  return pool;
}

export const sql: Sql = (text, params) => connection().query(text, params);

const transaction: Transaction = async (work) => {
  const client = await connection().connect();
  try {
    await client.query("BEGIN");
    const result = await work((text, params) => client.query(text, params));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

export const reviewRuns = repository(sql, transaction);
