// LOCAL TESTS ONLY - sample people, a bill and a group. Alex (555) 010-0001 and Sam (555) 010-0002.
export async function seed(be) {
  await be.pg.exec(`
    insert into tab.users (phone, name, is_admin, venmo_handle, payment_methods) values
      ('5550100001','Alex',true,'alex-demo','[{"type":"venmo","handle":"alex-demo"}]'),('5550100002','Sam',false,null,'[]'),('5550100003','Pat O''Brien',false,null,'[]');
    insert into tab.bills (id,name,restaurant,created_by_phone,created_by_name,status,tip_percentage,subtotal,tax_amount,tax_items,grand_total) values
      ('11111111-1111-4111-8111-111111111111','Kaya','Kaya','5550100001','Alex','active',20,63,4.10,'[{"label":"Tax","amount":4.10}]',79.70);
    insert into tab.items (bill_id,name,price,quantity,position) values
      ('11111111-1111-4111-8111-111111111111','Chicken inasal',28,1,0),('11111111-1111-4111-8111-111111111111','Kinilaw',19,1,1),('11111111-1111-4111-8111-111111111111','Laing',16,1,2);
    insert into tab.guests (bill_id,name,phone,device_fingerprint) values
      ('11111111-1111-4111-8111-111111111111','Alex','5550100001','fp-alex'),('11111111-1111-4111-8111-111111111111','Sam','5550100002','fp-sam'),('11111111-1111-4111-8111-111111111111','Pat O''Brien','5550100003',null);
    insert into tab.groups (id,name,created_by) values ('22222222-2222-4222-8222-222222222222','Beach weekend','5550100001');
    insert into tab.group_members (group_id,phone,display_name) values
      ('22222222-2222-4222-8222-222222222222','5550100001','Alex'),('22222222-2222-4222-8222-222222222222','5550100002','Sam');
  `);
}
