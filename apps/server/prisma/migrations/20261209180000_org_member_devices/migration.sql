-- TER-1281: a collaborator who exists only through an organization (instance role ORG_MEMBER) opens tickets from
-- the phone too. Enrolling a phone needs the `devices` grant (approving the request on the web, the app's own
-- device routes); every devices route only ever reads or changes the caller's own phones, so this grants nothing
-- of anyone else. Additive: the role kept no grant until now.
INSERT INTO "permissions" ("id", "resource", "action", "role_id")
SELECT 'perm_' || r."id" || '_devices_' || a, 'devices', a, r."id"
FROM "roles" r, unnest(ARRAY['create','read','update','delete']) AS a
WHERE r."name" = 'ORG_MEMBER'
ON CONFLICT DO NOTHING;
