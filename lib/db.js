import { neon } from "@neondatabase/serverless";

let run;
// Tests replace the database with a local one.
export const useRunner = fn => { run = fn; };
export function query(text, params = []) {
  if (!run) {
    const sql = neon(process.env.DATABASE_URL);
    run = (t, p) => sql.query(t, p);
  }
  return run(text, params);
}
