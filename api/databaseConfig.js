import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSecureContext } from 'node:tls';

const DEFAULT_CA = fileURLToPath(new URL('../certs/ca.pem', import.meta.url));
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function databaseConfig(connectionString, {
  production = false, forceTls = false, caPath = DEFAULT_CA, pilot = false, schema
} = {}) {
  let url;
  try { url = new URL(connectionString); } catch { throw new Error('Invalid database connection configuration'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.pathname.slice(1)) {
    throw new Error('Invalid database connection configuration');
  }
  // pg merges URI parameters over explicit client options. Never permit a URI to
  // silently replace the CA, disable hostname verification or redirect the host.
  for (const key of ['host', 'hostaddr', 'user', 'password', 'port', 'database', 'sslcert', 'sslkey']) {
    if (url.searchParams.has(key)) throw new Error('Unsupported database URI parameter');
  }
  if (pilot && (url.username !== 'ketso_academy_app' || [...url.searchParams.keys()].some(k =>
    !['sslmode', 'sslrootcert', 'ssl', 'uselibpqcompat'].includes(k)))) {
    throw new Error('Dedicated Academy database role and constrained URI required');
  }
  const tlsRequired = production || forceTls || !LOOPBACK.has(url.hostname);
  for (const key of ['sslmode', 'sslrootcert', 'ssl', 'uselibpqcompat', 'sslnegotiation']) url.searchParams.delete(key);
  let ssl = false;
  if (tlsRequired) {
    // Missing or malformed CA is a configuration error, not a reason to downgrade.
    let ca;
    try {
      ca = readFileSync(caPath, 'utf8');
      if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw new Error();
      createSecureContext({ ca });
    } catch { throw new Error('Database CA certificate is missing or invalid'); }
    ssl = { ca, rejectUnauthorized: true };
  }
  if (schema) {
    // Startup settings are applied before the first query, unlike asynchronous
    // connect listeners. Keep pre-existing administrator-supplied options.
    const options = url.searchParams.get('options') || '';
    url.searchParams.set('options', [options, '-c search_path=' + configuredSchema(schema)].filter(Boolean).join(' '));
  }
  return { connectionString: url.toString(), ssl };
}

export function configuredSchema(value = 'public') {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error('Invalid database schema configuration');
  return value;
}

// Only known, non-sensitive diagnostic fields. Never include SQL, URL, names,
// database error details, credentials, or payloads.
export function databaseErrorCode(error) {
  const code = error?.code;
  if (code === 'PILOT_ACL_DENIED' || code === 'PILOT_BUSY') return code;
  return typeof code === 'string' && /^(?:[0-9A-Z]{5}|E[A-Z_]{2,30})$/.test(code) ? code : 'UNKNOWN';
}
