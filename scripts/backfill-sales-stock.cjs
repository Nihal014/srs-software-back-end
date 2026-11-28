// One-time correction: sales recorded before sales moved finished-goods stock (see migration 041).
// For every delivery note, and every direct sale invoice, with no stock record, it takes the pieces from one stock
// location that holds enough for the whole document (production locations first), oldest lots first.
//
//   node scripts/backfill-sales-stock.cjs           shows what it would do (does the work, then rolls it back)
//   node scripts/backfill-sales-stock.cjs --apply   saves it
//
// Safe to run again: documents already recorded are skipped. A document that no location can cover is reported and
// left alone. Earlier sales returns are not restocked.
require('dotenv/config');
const mysql = require('mysql2/promise');

const APPLY = process.argv.includes('--apply');
const round3 = (n) => Math.round(n * 1000) / 1000;

async function main() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    decimalNumbers: true,
  });
  await db.beginTransaction();
  try {
    const [notes] = await db.query(`
      SELECT 'delivery' AS kind, d.id, d.dn_number AS number, d.delivery_date AS date, d.created_by, l.id AS line_id,
             l.product_id, l.qty_delivered AS qty
        FROM delivery_notes d JOIN delivery_note_lines l ON l.delivery_note_id = d.id
       WHERE NOT EXISTS (SELECT 1 FROM sales_lot_movements m JOIN delivery_note_lines x ON x.id = m.delivery_note_line_id
                          WHERE x.delivery_note_id = d.id)`);
    const [direct] = await db.query(`
      SELECT 'direct' AS kind, s.id, s.invoice_number AS number, s.invoice_date AS date, s.created_by, l.id AS line_id,
             l.product_id, l.qty
        FROM sales_invoices s JOIN sales_invoice_lines l ON l.sales_invoice_id = s.id
       WHERE s.delivery_note_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM sales_lot_movements m JOIN sales_invoice_lines x ON x.id = m.sales_invoice_line_id
                          WHERE x.sales_invoice_id = s.id)`);

    const documents = new Map();
    for (const row of [...notes, ...direct]) {
      const key = `${row.kind}:${row.id}`;
      if (!documents.has(key)) documents.set(key, { ...row, lines: [] });
      documents.get(key).lines.push(row);
    }
    const ordered = [...documents.values()].sort((a, b) => a.date - b.date || a.number.localeCompare(b.number));
    const [locations] = await db.query('SELECT id, name FROM delivery_locations ORDER BY is_production DESC, id');

    const lotsAt = async (locationId, productId) =>
      (
        await db.query(
          `SELECT l.id, l.lot_number, (l.qty_received - l.qty_consumed + l.qty_adjusted) AS available
             FROM product_lots l JOIN bundle_productions p ON p.id = l.production_id
            WHERE l.location_id = ? AND l.bundle_product_id = ? AND (l.qty_received - l.qty_consumed + l.qty_adjusted) > 0
            ORDER BY p.produced_date, l.id FOR UPDATE`,
          [locationId, productId],
        )
      )[0];

    let done = 0;
    let skipped = 0;
    for (const doc of ordered) {
      const needed = new Map();
      for (const l of doc.lines) needed.set(l.product_id, round3((needed.get(l.product_id) || 0) + l.qty));
      let from = null;
      for (const location of locations) {
        let covers = true;
        for (const [productId, qty] of needed) {
          const inStock = round3((await lotsAt(location.id, productId)).reduce((a, l) => a + l.available, 0));
          if (inStock < qty) covers = false;
        }
        if (covers) { from = location; break; }
      }
      if (!from) {
        console.log(`SKIP  ${doc.number}: no single location has enough stock for it`);
        skipped++;
        continue;
      }
      const taken = [];
      for (const line of doc.lines) {
        let remaining = round3(line.qty);
        for (const lot of await lotsAt(from.id, line.product_id)) {
          if (remaining <= 0) break;
          const take = round3(Math.min(lot.available, remaining));
          await db.query('UPDATE product_lots SET qty_consumed = qty_consumed + ? WHERE id = ?', [take, lot.id]);
          const column = doc.kind === 'delivery' ? 'delivery_note_line_id' : 'sales_invoice_line_id';
          await db.query(`INSERT INTO sales_lot_movements (lot_id, qty, ${column}, created_by) VALUES (?, ?, ?, ?)`, [
            lot.id, take, line.line_id, doc.created_by,
          ]);
          taken.push(`${take} from ${lot.lot_number}`);
          remaining = round3(remaining - take);
        }
      }
      const table = doc.kind === 'delivery' ? 'delivery_notes' : 'sales_invoices';
      await db.query(`UPDATE ${table} SET from_location_id = ? WHERE id = ?`, [from.id, doc.id]);
      console.log(`OK    ${doc.number}: ${taken.join(', ')} (${from.name})`);
      done++;
    }

    const [stock] = await db.query(`
      SELECT p.name AS product, d.name AS location, SUM(l.qty_received - l.qty_consumed + l.qty_adjusted) AS in_hand
        FROM product_lots l JOIN bundle_products p ON p.id = l.bundle_product_id JOIN delivery_locations d ON d.id = l.location_id
       GROUP BY p.id, d.id ORDER BY p.name, d.name`);
    console.log('Stock afterwards:');
    for (const s of stock) console.log(`      ${s.product} @ ${s.location}: ${s.in_hand}`);

    if (APPLY) await db.commit();
    else await db.rollback();
    console.log(`${done} document(s) corrected, ${skipped} skipped. ${APPLY ? 'SAVED.' : 'Dry run: nothing was saved.'}`);
  } catch (err) {
    await db.rollback();
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
