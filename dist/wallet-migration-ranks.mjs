export const migrationStats = new Map();

export function qualifiedMigration(record) {
 return !!record && record.launches >= 3 && record.migrations * 10 > record.launches;
}

export function compareWalletRanks(a, b) {
 if (a.active !== b.active) return Number(b.active) - Number(a.active);
 const ratingOrder = (b.rating ?? 0) - (a.rating ?? 0);
 if (!a.active) return ratingOrder;
 const qualifiedOrder = Number(qualifiedMigration(b.migration)) - Number(qualifiedMigration(a.migration));
 if (qualifiedOrder) return qualifiedOrder;
 if (!a.migration || !b.migration) {
  return Number(!!b.migration) - Number(!!a.migration) || ratingOrder;
 }
 return b.migration.migrations * Math.max(1,a.migration.launches) -
  a.migration.migrations * Math.max(1,b.migration.launches) ||
  b.migration.migrations - a.migration.migrations ||
  b.migration.launches - a.migration.launches ||
  ratingOrder;
}
