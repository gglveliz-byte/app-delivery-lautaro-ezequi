-- Test fixture for a migrated disposable PostgreSQL database only. No persistent data.
BEGIN;
DO $$
DECLARE
  category_id integer;
  first_merchant integer;
  second_merchant integer;
  first_product integer;
  second_product integer;
  courier integer;
  customer integer;
  admin_id integer;
  initial_order integer;
  next_order integer;
  historic_order integer;
  cancelled_order integer;
  entry_id integer;
  entry_total integer;
  closed_count integer;
  timestamp_found timestamp;
  fixture_time timestamp := '2026-03-01 13:15:00';
BEGIN
  INSERT INTO categories(name) VALUES ('Fixture') RETURNING id INTO category_id;
  INSERT INTO commerces(name, category_id, address, phone, commission_rate)
    VALUES ('Fixture comercio A', category_id, 'Fixture', '00001', 10) RETURNING id INTO first_merchant;
  INSERT INTO commerces(name, category_id, address, phone, commission_rate)
    VALUES ('Fixture comercio B', category_id, 'Fixture', '00002', 15) RETURNING id INTO second_merchant;
  INSERT INTO products(commerce_id, name, price)
    VALUES (first_merchant, 'Fixture A', 7.85) RETURNING id INTO first_product;
  INSERT INTO products(commerce_id, name, price)
    VALUES (second_merchant, 'Fixture B', 12.15) RETURNING id INTO second_product;
  INSERT INTO drivers(name, phone, commission_rate)
    VALUES ('Fixture reparto', '00003', 75) RETURNING id INTO courier;
  INSERT INTO customers(first_name, last_name, phone, address)
    VALUES ('Fixture', 'Cliente', '00004', 'Fixture') RETURNING id INTO customer;
  INSERT INTO users("unionId", role) VALUES ('fixture-commission-sql', 'admin') RETURNING id INTO admin_id;

  INSERT INTO orders(customer_id, driver_id, subtotal, delivery_fee, total, status, payment_method, transfer_recipient, delivery_address)
    VALUES (customer, courier, 20, 4.33, 24.33, 'on_the_way', 'transfer', 'driver', 'Fixture') RETURNING id INTO initial_order;
  INSERT INTO order_items(order_id, product_id, commerce_id, product_name, quantity, unit_price, total)
    VALUES (initial_order, first_product, first_merchant, 'Fixture A', 1, 7.85, 7.85),
           (initial_order, second_product, second_merchant, 'Fixture B', 1, 12.15, 12.15);

  IF EXISTS (SELECT 1 FROM commission_entries WHERE order_id = initial_order) THEN
    RAISE EXCEPTION 'undelivered order was booked';
  END IF;
  INSERT INTO driver_earnings(driver_id, order_id, amount, date) VALUES (courier, initial_order, 3.24, '2026-03-01');
  UPDATE orders SET status = 'delivered', updated_at = fixture_time WHERE id = initial_order;
  SELECT count(*) INTO entry_total FROM commission_entries WHERE order_id = initial_order AND direction = 'collect' AND delivered_at = fixture_time AND NOT settled;
  IF entry_total <> 3 THEN RAISE EXCEPTION 'expected two merchants plus a courier'; END IF;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE order_id = initial_order AND party_type = 'driver' AND amount = 1.09) THEN
    RAISE EXCEPTION 'driver residual does not use the recorded delivery earning';
  END IF;
  SELECT id INTO entry_id FROM commission_entries WHERE order_id = initial_order AND party_type = 'commerce' AND party_id = first_merchant AND amount = 0.79;
  IF entry_id IS NULL THEN RAISE EXCEPTION 'incorrect merchant rounding'; END IF;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE order_id = initial_order AND party_type = 'commerce' AND party_id = second_merchant AND amount = 1.82) THEN
    RAISE EXCEPTION 'second merchant must use its own rate';
  END IF;
  UPDATE commerces SET commission_rate = 20 WHERE id = first_merchant;
  UPDATE orders SET status = 'delivered' WHERE id = initial_order;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE id = entry_id AND amount = 0.79) THEN
    RAISE EXCEPTION 'historical ledger amount changed after rate edit';
  END IF;

  INSERT INTO orders(customer_id, driver_id, subtotal, delivery_fee, total, status, delivery_address)
    VALUES (customer, courier, 7.85, 4.33, 12.18, 'on_the_way', 'Fixture') RETURNING id INTO next_order;
  INSERT INTO order_items(order_id, product_id, commerce_id, product_name, quantity, unit_price, total)
    VALUES (next_order, first_product, first_merchant, 'Fixture A', 1, 7.85, 7.85);
  UPDATE orders SET status = 'delivered' WHERE id = next_order;

  UPDATE commission_entries SET settled = true, settled_at = fixture_time, settled_by = admin_id
    WHERE id = entry_id AND party_type = 'commerce' AND party_id = first_merchant AND direction = 'collect' AND NOT settled;
  GET DIAGNOSTICS closed_count = ROW_COUNT;
  IF closed_count <> 1 THEN RAISE EXCEPTION 'initial settlement not recorded'; END IF;
  UPDATE commission_entries SET settled = true, settled_at = now(), settled_by = admin_id
    WHERE id = entry_id AND party_type = 'commerce' AND party_id = first_merchant AND direction = 'collect' AND NOT settled;
  GET DIAGNOSTICS closed_count = ROW_COUNT;
  IF closed_count <> 0 THEN RAISE EXCEPTION 'repeat settlement modified a closed entry'; END IF;
  SELECT settled_at INTO timestamp_found FROM commission_entries WHERE id = entry_id AND settled_by = admin_id;
  IF timestamp_found IS DISTINCT FROM fixture_time THEN RAISE EXCEPTION 'audit details not preserved'; END IF;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE order_id = next_order AND party_type = 'commerce' AND party_id = first_merchant AND amount = 1.57 AND NOT settled) THEN
    RAISE EXCEPTION 'new commission was incorrectly settled or used stale rate';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE order_id = initial_order AND party_type = 'commerce' AND party_id = second_merchant AND NOT settled) THEN
    RAISE EXCEPTION 'unselected merchant incorrectly settled';
  END IF;

  INSERT INTO orders(customer_id, driver_id, subtotal, delivery_fee, total, status, payment_method, delivery_address, commerce_settled)
    VALUES (customer, courier, 7.85, 4.33, 12.18, 'on_the_way', 'transfer', 'Fixture', true) RETURNING id INTO historic_order;
  INSERT INTO order_items(order_id, product_id, commerce_id, product_name, quantity, unit_price, total)
    VALUES (historic_order, first_product, first_merchant, 'Fixture A', 1, 7.85, 7.85);
  UPDATE orders SET status = 'delivered' WHERE id = historic_order;
  IF NOT EXISTS (SELECT 1 FROM commission_entries WHERE order_id = historic_order AND party_type = 'commerce' AND direction = 'pay' AND amount = 6.28 AND settled AND settled_at IS NULL) THEN
    RAISE EXCEPTION 'legacy central transfer or legacy flag incorrectly mapped';
  END IF;

  INSERT INTO orders(customer_id, subtotal, delivery_fee, total, status, delivery_address)
    VALUES (customer, 1, 0, 1, 'received', 'Fixture') RETURNING id INTO cancelled_order;
  UPDATE orders SET status = 'cancelled' WHERE id = cancelled_order;
  IF EXISTS (SELECT 1 FROM commission_entries WHERE order_id = cancelled_order) THEN
    RAISE EXCEPTION 'cancelled order contributed to balance';
  END IF;

  BEGIN
    UPDATE orders SET status = 'cancelled' WHERE id = initial_order;
    RAISE EXCEPTION SQLSTATE 'ZA001' USING MESSAGE = 'booked delivery was reopened';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%figura en Comisiones%' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;
