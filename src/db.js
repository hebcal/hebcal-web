import mysql from 'mysql2';
import createError from 'http-errors';

/**
 * Maps `hebcal.mysql.tls` to mysql2's `ssl` option. The values are the ones
 * hebcal-api-go accepts, since both read the same INI file, except
 * `preferred`: mysql2 cannot fall back to plaintext if the server lacks TLS.
 * - unset or `false`: no TLS
 * - `skip-verify`: TLS, without checking the server's certificate
 * - `true`: TLS, checking the certificate and host name against the system CAs
 *
 * Anything else throws, so that a typo can't silently turn TLS off.
 * @param {string|boolean|undefined} value
 * @return {import('mysql2').SslOptions|undefined}
 */
export function mysqlSslOptions(value) {
  // the INI parser turns a bare true/false into a boolean
  const tls = String(value ?? '').trim().toLowerCase();
  switch (tls) {
    case '':
    case 'false':
      return undefined;
    case 'skip-verify':
      return {rejectUnauthorized: false};
    case 'true':
      return {rejectUnauthorized: true, verifyIdentity: true};
    default:
      throw new Error(`Unsupported hebcal.mysql.tls "${tls}": use true, skip-verify or false`);
  }
}

/** Represents a MySQL database pool */
export class MysqlDb {
  /**
   * We let this function throw an error instead of trying to handle ourselves.
   * @param {any} logger
   * @param {Object<string,string>} iniConfig
   */
  constructor(logger, iniConfig) {
    const host = iniConfig['hebcal.mysql.host'] || 'localhost';
    const port = +(iniConfig['hebcal.mysql.port']) || 3306;
    const user = iniConfig['hebcal.mysql.user'];
    const password = iniConfig['hebcal.mysql.password'];
    const database = iniConfig['hebcal.mysql.dbname'];
    const ssl = mysqlSslOptions(iniConfig['hebcal.mysql.tls']);
    const connURL = `mysql://${user}@${host}:${port}/${database}`;
    logger.info(`Connecting to ${connURL}`);
    const pool = mysql.createPool({
      host,
      port,
      user,
      password,
      database,
      ssl,
      connectionLimit: 6,
      waitForConnections: true,
      queueLimit: 0,
    });
    pool.getConnection(function(err, connection) {
      if (err) {
        logger.error(err, `Cannot connect to ${connURL}`);
        return;
      }
      // This only checks that MySQL is reachable; hand the connection back,
      // or it is held for the life of the process and the pool runs one short.
      connection.release();
    });
    this.pool = pool.promise();
  }
  /** */
  async query(...params) {
    try {
      const [rows] = await this.pool.query(...params);
      return rows;
    } catch (err) {
      throw createError(503, err, {expose: true});
    }
  }
  async query2(ctx, options) {
    if (typeof options?.sql !== 'string') {
      throw new TypeError('Invalid options to query2');
    }
    ctx.state.mysqlQuery = options.sql;
    const rows = await this.query(options);
    delete ctx.state.mysqlQuery;
    return rows;
  }
  /** */
  async execute(...params) {
    try {
      const [rows] = await this.pool.execute(...params);
      return rows;
    } catch (err) {
      throw createError(503, err, {expose: true});
    }
  }
  async execute2(ctx, options) {
    if (typeof options?.sql !== 'string') {
      throw new TypeError('Invalid options to query2');
    }
    ctx.state.mysqlQuery = options.sql;
    const rows = await this.execute(options);
    delete ctx.state.mysqlQuery;
    return rows;
  }
  /** */
  close() {
    return true;
  }
}
