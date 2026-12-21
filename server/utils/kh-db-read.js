const Database = require('better-sqlite3');
const { DB_PATH } = require('../config');

const MAX_ROWS = 50;
const MAX_CELL = 1000;
const NO_APPROVAL = '查询 KHarness 数据库必须由用户当次批准。请在支持人工审批的主对话中请求 kh_db_read。';
const quote = value => '"' + value.replaceAll('"', '""') + '"';

// 只接收结构化参数，不运行 Agent 提供的 SQL。标识符同时由 SQLite 元数据验证。
function readDatabase(args = {}, filename = DB_PATH) {
  const table = typeof args.table === 'string' ? args.table.trim() : '';
  const columns = String(args.columns ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (args.columns && !table) throw Error('读取字段前请指定表名');
  if (columns.length > 12) throw Error('每次最多读取 12 个字段');
  const reader = new Database(filename, { readonly: true, fileMustExist: true, timeout: 1000 });
  try {
    reader.pragma('query_only = ON');
    const tables = reader.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    if (!table) return { tables: tables.map(row => row.name) };
    if (!tables.some(row => row.name === table)) throw Error('该表不存在或不是普通数据表');
    const fields = reader.prepare('SELECT name, type FROM pragma_table_info(?, ?) ORDER BY cid').all(table, 'main');
    if (!columns.length) return { table, fields };
    const filter = typeof args.match_column === 'string' ? args.match_column.trim() : '';
    if (Boolean(filter) !== (typeof args.match_value === 'string')) throw Error('match_column 和 match_value 必须同时填写');
    const known = new Set(fields.map(row => row.name));
    if ([...columns, ...(filter ? [filter] : [])].some(column => !known.has(column))) throw Error('存在无效字段，请先查看字段列表');
    if (new Set(columns).size !== columns.length) throw Error('字段不能重复');
    const limit = args.limit == null ? 20 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROWS) throw Error(`limit 须为 1–${MAX_ROWS} 的整数`);
    const select = columns.map(column => {
      const id = quote(column);
      return `CASE WHEN typeof(${id})='blob' THEN '[二进制数据]' WHEN typeof(${id})='text' AND length(${id})>${MAX_CELL} THEN substr(${id},1,${MAX_CELL})||'…' ELSE ${id} END AS ${id}`;
    });
    const sql = `SELECT ${select.join(', ')} FROM ${quote(table)}${filter ? ` WHERE ${quote(filter)} = ?` : ''} LIMIT ?`;
    const values = filter ? [args.match_value, limit] : [limit];
    return { table, columns, rows: reader.prepare(sql).all(...values) };
  } finally { reader.close(); }
}

module.exports = { readDatabase, NO_APPROVAL };
