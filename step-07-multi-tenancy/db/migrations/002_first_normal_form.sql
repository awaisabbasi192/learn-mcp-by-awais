-- 002: FIRST NORMAL FORM (1NF): one value per cell, no repeating groups.
--
-- What breaks it in staging.flat_sales: product_names, categories, quantities and unit_prices
-- sometimes hold several values ("Cooking Oil 1L; Sugar 2kg"). A cell like that can't be summed,
-- filtered or joined. The fix: one row per product, with real types (date, integer, numeric).
--
-- Key: (org_id, order_ref, product_name). One order never lists the same product twice.

CREATE TABLE staging.sales_1nf (
	org_id         text          NOT NULL,
	order_ref      text          NOT NULL,
	order_date     date          NOT NULL,
	customer_name  text          NOT NULL,
	customer_email text          NOT NULL,
	customer_city  text          NOT NULL,
	product_name   text          NOT NULL,
	category_name  text          NOT NULL,
	quantity       integer       NOT NULL CHECK (quantity > 0),
	unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_ref, product_name)
);

-- unnest(...) with several arrays walks them side by side: the 1st product with the 1st category,
-- the 1st quantity and the 1st price, and so on. A row with one product gives one row.
INSERT INTO staging.sales_1nf
SELECT f.org_id,
       f.order_ref,
       f.order_date::date,
       trim(f.customer_name),
       lower(trim(f.customer_email)),
       trim(f.customer_city),
       trim(x.product_name),
       trim(x.category_name),
       trim(x.quantity)::integer,
       trim(x.unit_price)::numeric(10,2)
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
	string_to_array(f.product_names, ';'),
	string_to_array(f.categories, ';'),
	string_to_array(f.quantities, ';'),
	string_to_array(f.unit_prices, ';')
) AS x(product_name, category_name, quantity, unit_price);
