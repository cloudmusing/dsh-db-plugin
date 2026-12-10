import { MySQL, PostgreSQL } from 'dt-sql-parser'
export function makeEngines() { return { mysql: new MySQL(), pg: new PostgreSQL() } }
