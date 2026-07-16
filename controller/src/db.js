// A single shared connection pool used by every route/module that needs
// to read or write deployment records.

const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST || "db",
  port: parseInt(process.env.DB_PORT || "5432", 10),
  database: process.env.DB_NAME || "deployhub",
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "postgres",
});

module.exports = pool;
