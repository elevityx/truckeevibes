-- AC21 (#192, Spec_Food_Drink_S1): private.main_list / private.list_matches, the SQL twins of src/lib/lists.ts mainList and the six list matchers.
-- The case table below is scripts/fixtures/main-list-cases.json pasted row by row (scripts/parity-cases.test.mjs compares the two).
-- Every call into code under test goes through pg_temp.q, which turns a database error into a text value, so a missing function fails
-- single assertions instead of aborting the file. Written failing first: migration 20261207000400_categories_main.sql does not exist yet.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

create function pg_temp.q(p_expr text) returns text language plpgsql as $$
declare r text; v_msg text;
begin
  execute 'select (' || p_expr || ')::text' into r;
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text;
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
end $$;
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;

create temp table cases (name text, cats text, age text, main text, matches text);
insert into cases values
  ('arts+kids', '{arts,kids}', 'unknown', 'kids', '{kids,art,family}'),
  ('arts+music', '{arts,music}', 'unknown', 'music', '{music,art}'),
  ('music+food-drink 21+', '{food-drink,music}', '21_plus', 'music', '{music,food-drink,21-plus}'),
  ('nightlife 21+', '{nightlife}', '21_plus', '21-plus', '{21-plus}'),
  ('all ages only', '{}', 'all_ages', 'family', '{family}'),
  ('community only', '{community}', 'unknown', 'other', '{}'),
  ('empty unknown', '{}', 'unknown', 'other', '{}'),
  ('kids+music 21+ (no kids)', '{kids,music}', '21_plus', 'music', '{music,21-plus}'),
  ('family 18+ (not family)', '{family}', '18_plus', 'other', '{}'),
  ('owner 1 kids art class', '{arts,kids,learning}', 'unknown', 'kids', '{kids,art,family}'),
  ('owner 2 winter beach party', '{family,music,nightlife,outdoors}', 'unknown', 'music', '{music,outdoors,family}'),
  ('owner 3 apres ski at brewery', '{food-drink,nightlife,outdoors}', 'unknown', 'outdoors', '{outdoors,food-drink}'),
  ('owner 4 library holiday party', '{arts,community,holiday,kids,nightlife}', 'unknown', 'kids', '{kids,art,family}'),
  ('mockup Rustlers Moon', '{music,food-drink}', 'unknown', 'music', '{music,food-drink}'),
  ('mockup trivia tacos tequila', '{food-drink,nightlife}', 'unknown', 'food-drink', '{food-drink}'),
  ('mockup Country Fridays', '{food-drink}', 'unknown', 'food-drink', '{food-drink}'),
  ('line dance 21+', '{food-drink,arts,nightlife}', '21_plus', 'art', '{art,food-drink,21-plus}'),
  ('pancake breakfast', '{food-drink,outdoors,family,kids,learning}', 'unknown', 'kids', '{kids,outdoors,food-drink,family}'),
  ('kids 21+ is only 21+', '{kids}', '21_plus', '21-plus', '{21-plus}'),
  ('outdoors all ages', '{outdoors}', 'all_ages', 'outdoors', '{outdoors,family}'),
  ('kids family-age', '{kids}', 'family', 'kids', '{kids,family}'),
  ('food-drink all ages', '{food-drink}', 'all_ages', 'food-drink', '{food-drink,family}'),
  ('learning family-age', '{learning}', 'family', 'family', '{family}'),
  ('arts 18+', '{arts}', '18_plus', 'art', '{art}'),
  ('sports+markets unknown', '{sports,markets}', 'unknown', 'other', '{}'),
  ('family category only', '{family}', 'unknown', 'family', '{family}');

select is((select count(*)::int from cases), 26, 'AC21 the case table has all 26 rows of main-list-cases.json');

-- every row: main and matches
select pg_temp.eq(format($$private.main_list(%L::text[], %L)$$, c.cats, c.age), c.main, 'AC21 main_list: ' || c.name) from cases c order by c.name;
select pg_temp.eq(format($$private.list_matches(%L::text[], %L)$$, c.cats, c.age), c.matches, 'AC21 list_matches: ' || c.name) from cases c order by c.name;

-- nulls
select pg_temp.eq($$private.main_list(null, null)$$, 'other', 'AC21 main_list(null, null) is other');
select pg_temp.eq($$private.list_matches(null, null)$$, '{}', 'AC21 list_matches(null, null) is empty');
select pg_temp.eq($$private.main_list('{}'::text[], null)$$, 'other', 'AC21 main_list({}, null) is other');

-- shape: immutable, search_path = '' and no EXECUTE for any role
select pg_temp.eq($$(select string_agg(p.proname || ':' || p.provolatile::text || ':' || coalesce(p.proconfig::text, '-'), ',' order by p.proname)
                      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'private' and p.proname in ('main_list', 'list_matches'))$$,
  'list_matches:i:{"search_path=\"\""},main_list:i:{"search_path=\"\""}', 'AC21 both functions are immutable with search_path=""');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'private' and p.proname in ('main_list', 'list_matches') and p.prolang = (select oid from pg_language where lanname = 'sql'))$$,
  '2', 'AC21 both are language sql');
select pg_temp.eq(format($$has_function_privilege(%L, 'private.main_list(text[], text)', 'execute')$$, r), 'false', 'AC21 ' || r || ' has no EXECUTE on main_list')
  from unnest(array['anon', 'authenticated', 'service_role']) r;
select pg_temp.eq(format($$has_function_privilege(%L, 'private.list_matches(text[], text)', 'execute')$$, r), 'false', 'AC21 ' || r || ' has no EXECUTE on list_matches')
  from unnest(array['anon', 'authenticated', 'service_role']) r;

-- the migration's own checks, asserted again from outside
select pg_temp.eq($$(select string_agg(slug, ',' order by sort) from public.categories)$$,
  'kids,music,arts,outdoors,food-drink,family,community,markets,sports,nightlife,learning,holiday,halloween-fall,schools,members-only', 'AC21 categories.sort is the main order');
select pg_temp.eq($$private.valid_reason_code('cat:venue_kind')$$, 'true', 'AC21 cat:venue_kind is a valid reason code');
select pg_temp.eq($$private.adult_signal('tahoe tap haus')$$, 'true', 'AC21 adult_signal knows tap haus');
select pg_temp.eq($$private.adult_signal('happy hours')$$, 'true', 'AC21 adult_signal knows happy hours');
select pg_temp.eq($$private.adult_signal('pancake breakfast')$$, 'false', 'AC21 adult_signal is false for pancake breakfast');
select pg_temp.eq($$private.adult_signal('public house')$$, 'true', 'AC21 adult_signal knows public house');
select pg_temp.eq($$private.adult_signal('tasting room')$$, 'true', 'AC21 adult_signal knows tasting room');

select * from finish();
rollback;
