import { MySQL } from 'dt-sql-parser/dist/parser/mysql/index.js'
import { PostgreSQL } from 'dt-sql-parser/dist/parser/postgresql/index.js'
export function makeEngines() { return { mysql: new MySQL(), pg: new PostgreSQL() } }
