// LOCAL TESTS ONLY - more sample visits, so every part of Insights and the year in review has something to show:
// two years, older favourites, several cuisines, totals in two currencies.
export async function seedInsights({ be, visit, R, A, S }) {
  const both = [A, S], one = async (sql, args) => (await be.sql(sql, args))[0];
  const montreal = (await one(`insert into tab.cities (name, region) values ('Montreal', 'QC') returning id`)).id;
  for (const [name, cuisine, price] of [['Chez Margaux', 'French', 3], ['Petit Four', 'Bakery', 1]])
    R[name] = (await one(`insert into tab.restaurants (city_id, name, cuisine, neighborhood, price_level, created_by) values ($1, $2, $3, 'Plateau', $4, $5) returning id`, [montreal, name, cuisine, price, A])).id;
  const v = (at, on, a, s, total, dishes = [], extra = {}) => visit({ at, by: A, on, people: both, money: total ? [null, null, null, total] : [], rating: { ...(a && { [A]: [a] }), ...(s && { [S]: [s] }) }, dishes: dishes.map(([name, price, x, y, pic]) => [name, price, { ...(x && { [A]: [x] }), ...(y && { [S]: [y] }) }, pic]), ...extra });

  await v('Otto\'s High Dive', '2026-02-14', 9, 10, 124.6, [['Cuban sandwich', 18, 9, 9, ['#6b3d20', '#d9a441', '#7c2f1d']], ['Daiquiri', 14, 8, 10]], { colours: ['#7b4a26', '#e0a95a', '#4f6b3a'] });
  await v('The Ravenous Pig', '2026-03-21', 8, 8, 143.18, [['Pub burger', 21, 9, 7], ['Pretzel', 12, 8, 8]], { colours: ['#4b2e1d', '#b5713a', '#e2c07a'] });
  await v('Tori Tori', '2026-04-11', 8, 9, 88.4, [['Chicken thigh skewers', 9, 9, 9], ['Corn ribs', 11, 7, 8]]);
  await v('Se7en Bites', '2026-05-03', 6, 8, 41.75, [['Chicken biscuit', 15, 7, 9], ['Key lime pie', 8, 6, 9]]);
  await v('Tori Tori', '2026-05-30', 9, 9, 96.1);
  await v('Prato', '2026-07-18', null, null, 104.3);
  await v('Otto\'s High Dive', '2026-08-08', 9, 9, 131.05);
  await v('Tori Tori', '2026-12-05', 9, 8, 72.9, [['Shishito skewers', 8, 6, 7]]);
  await v('Chez Margaux', '2026-09-19', 9, 8, 212.4, [['Steak frites', 38, 9, 8]]);
  await v('Petit Four', '2026-09-20', 8, 9, 26.5, [['Kouign-amann', 6, 9, 10]]);
  await be.sql(`update tab.visits set currency = 'CAD' where restaurant_id in ($1, $2)`, [R['Chez Margaux'], R['Petit Four']]);
  await v('Kaya', '2025-10-04', 8, 9, 118.2, [['Laing', 15, 6, 8]]);
  await v('The Ravenous Pig', '2025-11-22', 7, 8, 97.6, [['Pub burger', 20, 8, 6]]);
  await v('Zaru', '2025-12-13', 8, 6, 52.3);
}
