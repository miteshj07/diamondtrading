-- Cost that leaves with stones returned to the supplier, so what is left of a
-- parcel keeps the right cost.
ALTER TABLE lot_movement ADD COLUMN cost_usd bigint CHECK (cost_usd >= 0);
ALTER TABLE lot_movement ADD COLUMN cost_inr bigint CHECK (cost_inr >= 0);

-- True when the owner typed the rate, so payments do not overwrite it.
ALTER TABLE purchase ADD COLUMN rate_by_hand boolean NOT NULL DEFAULT false;
ALTER TABLE sale ADD COLUMN rate_by_hand boolean NOT NULL DEFAULT false;
