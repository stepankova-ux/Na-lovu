-- Seed pro LOKÁLNÍ vývoj (supabase start / supabase db reset).
-- Vytvoří ukázkového učitele ucitel@example.com / heslo: ukazka123
-- a vloží ukázkové otázky a kvízy. V produkci se nepoužívá – tam vložíte
-- ukázková data tlačítkem v aplikaci (Přehled → Vložit ukázkové otázky).
do $$
declare v_id uuid := '00000000-0000-4000-8000-000000000001';
begin
  if not exists (select 1 from auth.users where id = v_id) then
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token,
      email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', 'ucitel@example.com',
      extensions.crypt('ukazka123', extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{"display_name":"Ukázkový učitel"}', now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_id, v_id::text, jsonb_build_object('sub', v_id::text, 'email', 'ucitel@example.com'),
      'email', now(), now(), now());
  end if;
  perform public._demo_content(v_id);
end $$;
