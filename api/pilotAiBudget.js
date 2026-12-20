// Prepaid maximum-cost reservations. All values use integer micro-US dollars.
// This is an internal server-side adapter contract, never a client-supplied quote.
const SCHEMA = 'ketso_academy_security_v25';
const deny = (message,status=403) => Object.assign(new Error(message), { status });
const ceiling = (tokens, rate) => (BigInt(tokens)*BigInt(rate)+999999n)/1000000n;

export function budgetTerms(row) {
  if (row?.enabled !== true || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(row.model ?? '')) throw deny('AI budget not configured');
  const n = (v, max) => {
    if (!/^\d+$/.test(String(v)) || BigInt(v)<1n || BigInt(v)>BigInt(max)) throw deny('AI budget not configured');
    return BigInt(v);
  };
  const maxInputTokens=Number(n(row.max_input_tokens,1000000));
  const maxOutputTokens=Number(n(row.max_output_tokens,4000));
  const reserve=ceiling(maxInputTokens,n(row.input_micro_usd_per_million,1000000000))+ceiling(maxOutputTokens,n(row.output_micro_usd_per_million,1000000000));
  const account=n(row.account_daily_micro_usd,1000000000), daily=n(row.global_daily_micro_usd,1000000000), monthly=n(row.global_monthly_micro_usd,10000000000);
  if (account>daily || daily>monthly || reserve>account) throw deny('AI budget not configured');
  return {model:row.model,maxInputTokens,maxOutputTokens,reserve,account,daily,monthly};
}

export async function reserveAiBudget(client, accountId) {
  const policy=(await client.query('SELECT * FROM '+SCHEMA+'.ai_budget_policy WHERE singleton=true')).rows[0];
  const terms=budgetTerms(policy);
  // Consistent ordering across instances; one transaction with the request-count
  // quotas and audit in staffPilot.js. Failures never leave partial reservations.
  for(const [kind,scope,limit] of [['month','global',terms.monthly],['day','global',terms.daily],['day','account:'+accountId,terms.account]]) {
    const result=await client.query(`INSERT INTO ${SCHEMA}.ai_budget_usage AS u(period_kind,period_start,scope,reserved_micro_usd)
      SELECT $1, CASE WHEN $1='month' THEN date_trunc('month',now() AT TIME ZONE 'UTC')::date ELSE (now() AT TIME ZONE 'UTC')::date END,$2,$3::bigint
      WHERE $3::bigint<=$4::bigint
      ON CONFLICT(period_kind,period_start,scope) DO UPDATE SET reserved_micro_usd=u.reserved_micro_usd+EXCLUDED.reserved_micro_usd
      WHERE u.reserved_micro_usd+EXCLUDED.reserved_micro_usd<=$4::bigint RETURNING reserved_micro_usd`,[kind,scope,terms.reserve.toString(),limit.toString()]);
    if(!result.rows.length) throw deny('AI spending limit reached',429);
  }
  return Object.freeze({model:terms.model,maxInputTokens:terms.maxInputTokens,maxOutputTokens:terms.maxOutputTokens,reservedMicroUsd:terms.reserve.toString()});
}
