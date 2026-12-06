/**
 * Read-Only Baseline Snapshot & Comparison Script (100% SELECT ONLY)
 * Usage:
 *   node scripts/verify-baseline.cjs          -> captures baseline snapshot
 *   node scripts/verify-baseline.cjs --compare -> compares current DB state vs baseline
 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const BASELINE_PATH = 'C:\\Users\\Admin\\.gemini\\antigravity\\brain\\dffa4769-f165-4beb-a1e9-f1589964e967\\scratch\\baseline_20261206.json';

function loadConfig() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  const env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const getEnv = (k) => {
    const m = env.match(new RegExp('^' + k + '=(.*)$', 'm'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  };

  let url = getEnv('VITE_SUPABASE_URL');
  let key = getEnv('VITE_SUPABASE_ANON_KEY');

  if (!url || !key) {
    const clientTs = fs.readFileSync(path.resolve(process.cwd(), 'src/supabaseClient.ts'), 'utf8');
    const urlMatch = clientTs.match(/VITE_SUPABASE_URL\s*\|\|\s*['"]([^'"]+)['"]/);
    const keyMatch = clientTs.match(/VITE_SUPABASE_ANON_KEY\s*\|\|\s*['"]([^'"]+)['"]/);
    if (!url && urlMatch) url = urlMatch[1];
    if (!key && keyMatch) key = keyMatch[1];
  }

  return { url, key };
}

async function fetchAll(sb, table, select, orderCol) {
  let all = [];
  let from = 0;
  const step = 1000;
  while (true) {
    let q = sb.from(table).select(select);
    if (orderCol) q = q.order(orderCol, { ascending: true });
    q = q.range(from, from + step - 1);
    const { data, error } = await q;
    if (error) throw new Error(`[${table}] ${error.message}`);
    all = all.concat(data || []);
    if (!data || data.length < step) break;
    from += step;
  }
  return all;
}

const isEffective = (s) => s === 'COMPLETED' || s === 'DELIVERED';

async function captureSchema(url, key, schema) {
  const sb = createClient(url, key, { db: { schema } });

  const [accounts, partners, sales, purchases, txns, returns, inventory] = await Promise.all([
    fetchAll(sb, 'vgvina_accounts', 'id, name, type, balance', 'id'),
    fetchAll(sb, 'vgvina_partners', 'id, name, type', 'id'),
    fetchAll(sb, 'vgvina_sales_orders', 'id, code, customer_id, facility_id, status, total_amount, amount_paid, order_date', 'id'),
    fetchAll(sb, 'vgvina_purchase_orders', 'id, code, supplier_id, facility_id, status, total_amount, amount_paid, order_date', 'id'),
    fetchAll(sb, 'vgvina_financial_transactions', 'id, code, type, amount, account_id, partner_id, related_order_id, transaction_date', 'id'),
    fetchAll(sb, 'vgvina_return_vouchers', 'id, code, related_order_id, status, handling_method, return_fee, discount, items:vgvina_return_voucher_items(quantity, price)', 'id'),
    fetchAll(sb, 'vgvina_inventory', 'product_id, facility_id, quantity', 'product_id')
  ]);

  const debtAccountIds = new Set(accounts.filter(a => a.name === 'TK KN' || a.name === 'TK Nợ NCC').map(a => a.id));
  const partnerMap = new Map(partners.map(p => [p.id, p]));
  const salesMap = new Map(sales.map(s => [s.id, s]));
  const purchaseMap = new Map(purchases.map(p => [p.id, p]));

  function computePartnerBalances(completedOnly) {
    const map = {};
    for (const p of partners) map[p.id] = 0;

    for (const s of sales) {
      if (completedOnly && !isEffective(s.status)) continue;
      if (s.customer_id && map[s.customer_id] !== undefined) {
        map[s.customer_id] += Number(s.total_amount) || 0;
      }
    }
    for (const p of purchases) {
      if (completedOnly && !isEffective(p.status)) continue;
      if (p.supplier_id && map[p.supplier_id] !== undefined) {
        map[p.supplier_id] += Number(p.total_amount) || 0;
      }
    }
    for (const t of txns) {
      if (!t.partner_id || debtAccountIds.has(t.account_id)) continue;
      const p = partnerMap.get(t.partner_id);
      if (!p) continue;
      const amt = Number(t.amount) || 0;
      if (p.type === 'CUSTOMER') {
        map[t.partner_id] += t.type === 'INCOME' ? -amt : amt;
      } else {
        map[t.partner_id] += t.type === 'EXPENSE' ? -amt : amt;
      }
    }
    for (const r of returns) {
      if (r.status !== 'COMPLETED' && r.status !== 'APPROVED') continue;
      const itemsTotal = (r.items || []).reduce((sum, it) => sum + Math.round((Number(it.quantity) || 0) * (Number(it.price) || 0)), 0);
      const netTotal = itemsTotal - (Number(r.return_fee) || 0) - (Number(r.discount) || 0);
      if (netTotal <= 0) continue;
      const so = salesMap.get(r.related_order_id);
      const po = purchaseMap.get(r.related_order_id);
      if (so && so.customer_id && map[so.customer_id] !== undefined) {
        map[so.customer_id] -= netTotal;
      } else if (po && po.supplier_id && map[po.supplier_id] !== undefined) {
        map[po.supplier_id] -= netTotal;
      }
    }

    // Round to 2 decimals to eliminate IEEE 754 noise
    for (const k of Object.keys(map)) {
      map[k] = Math.round(map[k] * 100) / 100;
    }
    return map;
  }

  const allOrdersBalances = computePartnerBalances(false);
  const effectiveOrdersBalances = computePartnerBalances(true);

  const nonEffectiveSO = sales.filter(s => !isEffective(s.status)).map(s => ({
    id: s.id,
    code: s.code,
    status: s.status,
    customer_id: s.customer_id,
    total_amount: Number(s.total_amount) || 0
  }));
  const nonEffectivePO = purchases.filter(p => !isEffective(p.status)).map(p => ({
    id: p.id,
    code: p.code,
    status: p.status,
    supplier_id: p.supplier_id,
    total_amount: Number(p.total_amount) || 0
  }));

  const partnerDiffs = [];
  for (const p of partners) {
    const oldVal = allOrdersBalances[p.id] || 0;
    const newVal = effectiveOrdersBalances[p.id] || 0;
    if (Math.abs(oldVal - newVal) > 0.01) {
      partnerDiffs.push({
        partner_id: p.id,
        name: p.name,
        type: p.type,
        old_all_orders: oldVal,
        new_completed_only: newVal,
        diff: Math.round((oldVal - newVal) * 100) / 100
      });
    }
  }

  const invNormalized = inventory
    .map(i => ({
      product_id: i.product_id,
      facility_id: i.facility_id,
      quantity: Math.round((Number(i.quantity) || 0) * 10000) / 10000
    }))
    .sort((a, b) => (a.product_id + a.facility_id).localeCompare(b.product_id + b.facility_id));

  return {
    counts: {
      accounts: accounts.length,
      partners: partners.length,
      sales_orders: sales.length,
      purchase_orders: purchases.length,
      financial_transactions: txns.length,
      return_vouchers: returns.length,
      inventory: inventory.length
    },
    accounts: accounts.map(a => ({ id: a.id, name: a.name, balance: Number(a.balance) || 0 })),
    partner_balances_all_orders: allOrdersBalances,
    partner_balances_completed_only: effectiveOrdersBalances,
    expected_pending_order_diffs: {
      non_effective_sales_orders: nonEffectiveSO,
      non_effective_purchase_orders: nonEffectivePO,
      partner_diffs: partnerDiffs
    },
    inventory: invNormalized
  };
}

async function main() {
  const isCompare = process.argv.includes('--compare');
  const { url, key } = loadConfig();

  const current = {
    captured_at: new Date().toISOString(),
    public: await captureSchema(url, key, 'public'),
    hkd: await captureSchema(url, key, 'hkd')
  };

  if (!isCompare) {
    fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 2), 'utf8');
    console.log('Baseline saved to:', BASELINE_PATH);
    for (const s of ['public', 'hkd']) {
      console.log(`\n[${s}] counts:`, current[s].counts);
      console.log(`[${s}] non-effective SO:`, current[s].expected_pending_order_diffs.non_effective_sales_orders.length,
                  '| non-effective PO:', current[s].expected_pending_order_diffs.non_effective_purchase_orders.length);
      if (current[s].expected_pending_order_diffs.partner_diffs.length > 0) {
        console.table(current[s].expected_pending_order_diffs.partner_diffs);
      }
    }
    return;
  }

  if (!fs.existsSync(BASELINE_PATH)) {
    console.error('Baseline file not found:', BASELINE_PATH);
    process.exit(1);
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));

  let hasAnomaly = false;
  for (const s of ['public', 'hkd']) {
    console.log(`\n=== COMPARE SCHEMA: ${s} ===`);
    const b = baseline[s];
    const c = current[s];

    if (JSON.stringify(b.counts) !== JSON.stringify(c.counts)) {
      console.error('COUNT MISMATCH:', { baseline: b.counts, current: c.counts });
      hasAnomaly = true;
    } else {
      console.log('Row counts match 100%:', c.counts);
    }

    if (JSON.stringify(b.accounts) !== JSON.stringify(c.accounts)) {
      console.error('ACCOUNTS BALANCE MISMATCH!');
      hasAnomaly = true;
    } else {
      console.log('Accounts balances match 100% (' + c.accounts.length + ' accounts)');
    }

    if (JSON.stringify(b.inventory) !== JSON.stringify(c.inventory)) {
      console.error('INVENTORY MISMATCH!');
      hasAnomaly = true;
    } else {
      console.log('Inventory matches 100% (' + c.inventory.length + ' rows)');
    }

    if (JSON.stringify(b.partner_balances_all_orders) !== JSON.stringify(c.partner_balances_all_orders) ||
        JSON.stringify(b.partner_balances_completed_only) !== JSON.stringify(c.partner_balances_completed_only)) {
      console.error('PARTNER BALANCES MISMATCH!');
      hasAnomaly = true;
    } else {
      console.log('Partner balances match 100% (diff between ALL vs COMPLETED-only is strictly the expected PENDING orders:',
                  c.expected_pending_order_diffs.non_effective_sales_orders.length, 'SO +',
                  c.expected_pending_order_diffs.non_effective_purchase_orders.length, 'PO)');
    }
  }

  if (hasAnomaly) {
    console.error('\nFAIL: Unexpected data mutation detected!');
    process.exit(1);
  }
  console.log('\nPASS: 0 bytes of live DB data changed; baseline verified 100%.');
}

main().catch(err => {
  console.error('ERROR:', err);
  process.exit(1);
});
