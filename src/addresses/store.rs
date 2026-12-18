//! Store the searchable text separately from routing graphs. A tile replacement
//! and its search-index updates commit together, even during a bulk import.
use super::{Address, Hit, Tile, normalize};
use rusqlite::{Connection, OptionalExtension, params};
use std::{collections::HashMap, io::BufRead, time::Duration};

pub(super) fn credits() -> rusqlite::Result<Vec<String>> {
    let db = open()?;
    db.prepare("SELECT credit FROM sources ORDER BY credit")?
        .query_map([], |row| row.get(0))?
        .collect()
}

fn open() -> rusqlite::Result<Connection> {
    let db = Connection::open(".pilo/addresses.sqlite")?;
    db.busy_timeout(Duration::from_secs(8))?;
    Ok(db)
}

pub fn init() -> Result<(), Box<dyn std::error::Error>> {
    std::fs::create_dir_all(".pilo")?;
    let db = open()?;
    db.execute_batch(
        "
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS tiles(tile INTEGER PRIMARY KEY, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, credit TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS addresses(
            id INTEGER PRIMARY KEY, tile INTEGER NOT NULL, name TEXT NOT NULL,
            detail TEXT NOT NULL, lon REAL NOT NULL, lat REAL NOT NULL,
            source INTEGER NOT NULL REFERENCES sources(id), imported INTEGER NOT NULL,
            street_key TEXT NOT NULL, UNIQUE(tile,street_key,imported));
        CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(words);
        CREATE TRIGGER IF NOT EXISTS remove_terms AFTER DELETE ON addresses BEGIN
            DELETE FROM terms WHERE rowid=old.id;
        END;
    ",
    )?;
    // Old versions considered missing address tiles fresh for two weeks.
    if db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))? == 0 {
        db.execute_batch("BEGIN IMMEDIATE;
            UPDATE tiles SET updated=0 WHERE (SELECT count(*) FROM addresses a WHERE a.tile=tiles.tile)<256;
            PRAGMA user_version=1;
            COMMIT;")?;
    }
    Ok(())
}

fn write(db: &Connection, rows: &[Address], imported: bool) -> rusqlite::Result<usize> {
    let mut credit = db.prepare("INSERT OR IGNORE INTO sources(credit) VALUES(?)")?;
    let mut insert = db.prepare(
        "INSERT OR IGNORE INTO addresses(tile,name,detail,lon,lat,source,imported,street_key)
        VALUES(?1,?2,?3,?4,?5,(SELECT id FROM sources WHERE credit=?6),?7,?8)",
    )?;
    let mut index = db.prepare("INSERT INTO terms(rowid,words) VALUES(?,?)")?;
    let mut count = 0;
    for a in rows {
        let tile = Tile::at(a.point).id();
        let (name, detail, point) = a.hit();
        let street = normalize(&name);
        credit.execute([&a.source])?;
        if insert.execute(params![
            tile, name, detail, point[0], point[1], a.source, imported, street
        ])? > 0
        {
            index.execute(params![
                db.last_insert_rowid(),
                format!("{street} {}", normalize(&detail))
            ])?;
            count += 1;
        }
    }
    Ok(count)
}

pub fn import() -> Result<(), Box<dyn std::error::Error>> {
    init()?;
    let mut db = open()?;
    let mut batch = Vec::new();
    let mut count = 0;
    let mut invalid = 0;
    for line in std::io::stdin().lock().lines() {
        let row: Address = serde_json::from_str(&line?)?;
        if !row.valid() {
            invalid += 1;
            continue;
        }
        batch.push(row);
        if batch.len() == 5000 {
            let tx = db.transaction()?;
            count += write(&tx, &batch, true)?;
            tx.commit()?;
            batch.clear();
        }
    }
    let tx = db.transaction()?;
    count += write(&tx, &batch, true)?;
    tx.commit()?;
    println!("Indexed {count} new street addresses. Skipped {invalid} invalid records.");
    Ok(())
}

pub(super) fn replace(tile: Tile, rows: &[Address]) -> rusqlite::Result<()> {
    let mut db = open()?;
    let tx = db.transaction()?;
    tx.execute(
        "DELETE FROM addresses WHERE tile=? AND imported=0",
        [tile.id()],
    )?;
    write(&tx, rows, false)?;
    tx.execute(
        "INSERT OR REPLACE INTO tiles VALUES(?,unixepoch())",
        [tile.id()],
    )?;
    tx.commit()
}

fn result(row: &rusqlite::Row<'_>) -> rusqlite::Result<Hit> {
    Ok((row.get(0)?, row.get(1)?, [row.get(2)?, row.get(3)?]))
}

// County exports can omit the final compass direction. Collapse only close
// copies of the same house and keep the more specific spelling.
fn deduplicate(hits: Vec<Hit>) -> Vec<Hit> {
    let mut seen: HashMap<String, Vec<usize>> = HashMap::new();
    let mut unique: Vec<Hit> = Vec::new();
    for hit in hits {
        let street = normalize(&hit.0);
        let base = match street.rsplit_once(' ') {
            Some((s, "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se")) => s,
            _ => &street,
        };
        let entries = seen.entry(base.into()).or_default();
        if let Some(i) = entries.iter().copied().find(|&i| {
            let other = &unique[i];
            (other.2[0] - hit.2[0]).hypot(other.2[1] - hit.2[1]) < 0.00015
                && super::same_street(&other.0, &hit.0)
        }) {
            if street.len() > normalize(&unique[i].0).len() {
                unique[i] = hit
            }
        } else {
            entries.push(unique.len());
            unique.push(hit)
        }
    }
    unique
}

pub(super) fn read(tile: Tile) -> rusqlite::Result<(Option<bool>, Vec<Hit>)> {
    let db = open()?;
    let age: Option<i64> = db
        .query_row(
            "SELECT unixepoch()-updated FROM tiles WHERE tile=?",
            [tile.id()],
            |r| r.get(0),
        )
        .optional()?;
    // A county import wins over the same street address from a general source.
    let mut stmt = db.prepare(
        "SELECT name,detail,lon,lat,max(CASE WHEN detail LIKE 'Estimated parcel%' THEN -1 ELSE imported END) FROM addresses
        WHERE tile=? GROUP BY street_key",
    )?;
    let rows = stmt
        .query_map([tile.id()], result)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let fresh = age.map(|seconds| seconds < if rows.is_empty() { 3600 } else { 14 * 86400 });
    Ok((fresh, deduplicate(rows)))
}

pub(super) fn find(query: &str, near: Option<super::Point>) -> rusqlite::Result<Vec<Hit>> {
    let normalized = super::query_terms(query);
    let words: Vec<_> = normalized.split_whitespace().take(16).collect();
    if words.is_empty() {
        return Ok(vec![]);
    }
    // Match previous indexes that kept some suffixes expanded. Only normalized
    // alphanumeric tokens and the bundled vocabulary enter the FTS expression.
    let pattern = words
        .iter()
        .enumerate()
        .map(|(i, word)| {
            let prefix = if i + 1 == words.len() { "*" } else { "" };
            let mut variants = vec![format!("{word}{prefix}")];
            for (long, short) in &super::WORDS.suffixes {
                if short == word {
                    variants.push(long.clone())
                }
            }
            format!("({})", variants.join(" OR "))
        })
        .collect::<Vec<_>>()
        .join(" AND ");
    let db = open()?;
    let mut stmt = db.prepare(
        "SELECT name,detail,lon,lat FROM terms
        JOIN addresses a ON a.id=terms.rowid WHERE terms MATCH ?
        AND NOT EXISTS(SELECT 1 FROM addresses b WHERE b.tile=a.tile AND b.street_key=a.street_key
        AND b.imported!=a.imported AND (CASE WHEN b.detail LIKE 'Estimated parcel%' THEN -1 ELSE b.imported END)
        > (CASE WHEN a.detail LIKE 'Estimated parcel%' THEN -1 ELSE a.imported END)) LIMIT 250",
    )?;
    let hits = stmt
        .query_map([pattern], result)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut hits = deduplicate(hits);
    if words.len() > 1 && words[0].starts_with(|c: char| c.is_ascii_digit()) {
        hits.retain(|(name, _, _)| normalize(name).split_whitespace().next() == Some(words[0]));
    }
    hits.sort_by_cached_key(|(name, detail, point)| {
        let street = normalize(name);
        (
            !normalized.starts_with(&street),
            !street.starts_with(&normalized),
            detail.starts_with("Estimated"),
            near.map(|[x, y]| {
                (((point[0] - x) * y.to_radians().cos()).hypot(point[1] - y) * 111195.) as u32
            }),
            name.len(),
        )
    });
    hits.truncate(10);
    Ok(hits)
}
