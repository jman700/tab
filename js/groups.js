// ============================================================
// TAB — Groups
// Data access for groups, members, expenses, and splits.
// Depends on: Api (js/api.js), Balance (js/balance.js) for the pages that show bills. Every call is authorized server-side
// (group membership / creator / invite token) — see lib/tab/ops/groups.js.
// ============================================================

const Groups = (() => {

  async function createGroup(name, phone, displayName) {
    if (!name || typeof name !== 'string') return { error: new Error('Invalid group name') };
    if (!displayName || typeof displayName !== 'string') return { error: new Error('Invalid display name') };
    const { data, error } = await Api.call('group_create', { name: name.trim(), display_name: displayName });
    if (error) return { error };
    return { data };
  }

  async function getMyGroups() {
    // Server returns the caller's groups, newest joined first.
    const { data, error } = await Api.call('groups_mine');
    if (error) return { error };
    return { data: data || [] };
  }

  // Non-members receive a stub ("Private group") rather than an error, so the page can explain.
  async function getGroup(id) {
    const { data, error } = await Api.call('group_get', { id });
    if (error) return { error };
    return { data: data.group };
  }

  async function getMembers(groupId) {
    const { data, error } = await Api.call('group_members', { id: groupId });
    if (error) return { error };
    return { data: data.members || [] };
  }

  // Payment profiles (Venmo etc.) of the group's members — members only.
  async function getMemberProfiles(groupId) {
    const { data, error } = await Api.call('group_members', { id: groupId, profiles: true });
    if (error) return { error };
    return { data: data.profiles || {} };
  }

  async function joinGroup(groupId, inviteToken, phone, displayName) {
    if (!inviteToken) return { error: new Error('Missing invite token') };
    const { data, error } = await Api.call('group_join', { id: groupId, token: inviteToken, display_name: displayName });
    if (error) return { error };
    return { data: data.group, alreadyMember: !!data.alreadyMember };
  }

  async function addExpense(groupId, expense, splits) {
    // expense: { description, amount, currency, paid_by, split_method, note, expense_date }
    // splits: [{ phone, amount }]
    const { data, error } = await Api.call('expense_save', { group_id: groupId, expense, splits });
    if (error) return { error };
    return { data };
  }

  async function getExpenses(groupId) {
    const { data, error } = await Api.call('group_expenses', { id: groupId });
    if (error) return { error };
    return { data: data || [] };
  }

  // The last copy of everything on a group's page, or null when this device does not have all of it.
  function kept(id) {
    const [g, m, e, b, s] = [['group_get', { id }], ['group_members', { id, profiles: true }], ['group_expenses', { id }], ['group_bills', { id }], ['settlements_get', { id }]].map(c => Api.kept(...c));
    return g?.group && m && e && b && s ? { group: g.group, members: m.members, profiles: m.profiles || {}, money: [{ data: e }, { data: buildBills(b) }, { data: s }] } : null;
  }

  async function deleteExpense(expenseId) {
    const { error } = await Api.call('expense_delete', { expense_id: expenseId });
    if (error) return { error };
    return { data: true };
  }

  async function updateExpense(expenseId, expense, splits, groupId) {
    const { error } = await Api.call('expense_save', { group_id: groupId, expense_id: expenseId, expense, splits });
    if (error) return { error };
    return { data: true };
  }

  // Turns raw bill rows (bills + claims/items/guests) into the shape the group pages render:
  // memberShares (who owes what on the bill) and billPayers (who fronted the money).
  function buildBills({ bills, claims: allClaims, items: allItems, guests: allGuests }) {
    if (!bills || bills.length === 0) return [];
    const claimsByBill = {};
    const itemsByBill  = {};
    const guestsByBill = {};
    (allClaims || []).forEach(c => { if (!claimsByBill[c.bill_id]) claimsByBill[c.bill_id] = []; claimsByBill[c.bill_id].push(c); });
    (allItems  || []).forEach(i => { if (!itemsByBill[i.bill_id])  itemsByBill[i.bill_id]  = []; itemsByBill[i.bill_id].push(i); });
    (allGuests || []).forEach(g => { if (!guestsByBill[g.bill_id]) guestsByBill[g.bill_id] = []; guestsByBill[g.bill_id].push(g); });

    return bills.map(row => {
        const claims     = claimsByBill[row.id] || [];
        const items      = itemsByBill[row.id]  || [];
        const scale      = currencyScale(row.currency);
        // Worked out from the items, so an edited price never shows up as an unclaimed amount.
        const bill       = { ...row, grand_total: items.length ? splitExact([getBillTotals(items, row).total], scale)[0] : row.grand_total };
        const guests     = guestsByBill[bill.id] || [];
        const participants = Array.isArray(bill.group_participants) && bill.group_participants.length > 0
          ? bill.group_participants
          : null;

        // Claims are the source of truth whenever they exist — they reflect
        // what people actually ordered. group_participants equal-split is the
        // fallback for bills with no item claims.
        let memberShares;
        if (claims.length > 0) {
          memberShares = guests.map(g => ({
            phone:  g.phone,
            amount: getPersonShare(g.phone, claims, items, guests, bill),
          }));
        } else if (participants) {
          memberShares = Balance.splitCents(bill.grand_total, participants.map(() => 1), scale).map((amount, i) => ({ phone: participants[i], amount }));
        } else {
          memberShares = [];
        }

        // Who fronted the money. A payer listed without an amount paid an equal part of whatever the others did not.
        const listed = (Array.isArray(bill.payers) ? bill.payers : []).filter(p => p?.phone);
        const known  = listed.reduce((s, p) => s + (p.amount || 0), 0);
        const blanks = listed.filter(p => p.amount == null).length;
        const each   = blanks ? Math.max(0, (bill.grand_total || 0) - known) / blanks : 0;
        const billPayers = listed.length
          ? listed.map(p => ({ phone: p.phone, amount: p.amount ?? each }))
          : [{ phone: bill.paid_by_phone || bill.created_by_phone, amount: bill.grand_total || 0 }];

        return { ...bill, paid_by_phone: billPayers[0].phone, memberShares, billPayers };
    });
  }

  async function getBillsForGroup(groupId) {
    const { data, error } = await Api.call('group_bills', { id: groupId });
    if (error) return { error };
    return { data: buildBills(data) };
  }

  // Shareable recap (no sign-in). Phones come back as opaque ids; the page only compares them.
  async function getRecap(groupId) {
    const { data, error } = await Api.pub('group_recap', { id: groupId });
    if (error) return { error };
    return { data: { ...data, bills: buildBills(data) } };
  }

  async function addSettlement(groupId, settlement) {
    // settlement: { paid_by, paid_to, amount, currency, method, note } - amount in the currency actually paid
    const { data, error } = await Api.call('settlement_add', { group_id: groupId, settlement });
    if (error) return { error };
    return { data };
  }

  async function getSettlements(groupId) {
    const { data, error } = await Api.call('settlements_get', { id: groupId });
    if (error) return { error };
    return { data: data || [] };
  }

  async function deleteSettlement(settlementId) {
    const { error } = await Api.call('settlement_delete', { settlement_id: settlementId });
    if (error) return { error };
    return { data: true };
  }

  async function addMember(groupId, phone, displayName) {
    // Re-adding an existing member updates their display name.
    const { error } = await Api.call('group_member_add', { id: groupId, phone, name: displayName });
    if (error) return { error };
    return { data: true };
  }

  async function removeMember(groupId, phone) {
    // Refused (code 'has_activity', the message says why) for anyone with money in the group,
    // otherwise balances would silently change for everyone else.
    const { error } = await Api.call('group_member_remove', { id: groupId, phone });
    if (error) return { error };
    return { data: true };
  }

  async function closeGroup(groupId, reopen = false) {
    const { error } = await Api.call('group_close', { id: groupId, reopen: !!reopen });
    if (error) return { error };
    return {};
  }

  async function deleteGroup(groupId) {
    // Bills keep their data but lose the group link.
    const { error } = await Api.call('group_delete', { id: groupId });
    if (error) return { error };
    return {};
  }

  async function assignBillToGroup(billId, groupId, participants) {
    const { error } = await Api.call('bill_group', { id: billId, group_id: groupId || null, participants: participants || [] });
    if (error) return { error };
    return {};
  }

  return {
    createGroup,
    getMyGroups,
    getGroup,
    getMembers,
    getMemberProfiles,
    joinGroup,
    addExpense,
    getExpenses,
    kept,
    deleteExpense,
    updateExpense,
    getBillsForGroup,
    getRecap,
    addSettlement,
    getSettlements,
    deleteSettlement,
    addMember,
    removeMember,
    closeGroup,
    deleteGroup,
    assignBillToGroup,
  };
})();
