-- Exercise real grants, the ingest RPC, held-run replay, and three-strike removal.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into public.sources(slug,name,homepage_url,allowed_hosts,family,class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config)
values ('calendar-proof','Calendar Proof','https://example.test/events',array['example.test'],'html_finalsite','organizer','auto',true,'24h',
        'permitted',array['html'],'https://example.test/terms',repeat('a',64),'test',now(),now()+interval '30 days','{"tz":"America/New_York"}');

create function pg_temp.grant_source() returns jsonb language plpgsql as $$
declare g jsonb;
begin
  update public.sources set next_due_at = now() where slug='calendar-proof';
  select x into strict g from jsonb_array_elements(public.svc_issue_run_grants()->'grants') x
    where x#>>'{source,slug}'='calendar-proof';
  return g;
end $$;
create function pg_temp.batch(items jsonb, meta jsonb default '{}') returns jsonb language sql as $$
  select public.svc_ingest_batch(pg_temp.grant_source()->>'grant',
     jsonb_build_object('status','ok','started_at',now(),'parser_version','calendar-test') || meta,items)
$$;
create function pg_temp.localday(i int) returns date language sql stable as $$
  select (now() at time zone 'America/New_York')::date + i
$$;
create function pg_temp.scope(lo int, hi int) returns jsonb language sql as $$
  select jsonb_build_object('covered_from',pg_temp.localday(lo),'covered_until',pg_temp.localday(hi))
$$;
create function pg_temp.item(k text, day int, hr int default 12) returns jsonb language sql as $$
  select jsonb_build_object('externalKey',k,'title','School performance '||k,
    'startsAt',to_char(((pg_temp.localday(day)+make_time(hr,0,0)) at time zone 'America/New_York') at time zone 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS"Z"'),'timeKnown',true,'allDay',false,'venueName','Test Hall','town','Truckee',
    'url','https://example.test/events','categoriesHint',jsonb_build_array('music'))
$$;
create function pg_temp.event(k text) returns public.source_events language sql stable as $$
  select se.* from public.source_events se join public.sources s on s.id=se.source_id
    where s.slug='calendar-proof' and se.external_key=k
$$;
create temp table results(label text primary key,r jsonb);
insert into results values('initial',pg_temp.batch(jsonb_build_array(
  pg_temp.item('soon',2,0),pg_temp.item('boundary',7,0),pg_temp.item('far',50)),pg_temp.scope(0,90)||'{"calendar_sweep":"quarter"}'));
select is((select r->>'new' from results where label='initial'),'3','first broad batch stores three observations');
select ok((pg_temp.grant_source()#>>'{source,last_quarter_sweep_at}') is not null,'next grant carries successful wide sweep timestamp');

update public.sources set last_success_at=now()-interval '12 hours', content_hash='previous' where slug='calendar-proof';
insert into results values('partial',pg_temp.batch(jsonb_build_array(pg_temp.item('observed',3)),
  pg_temp.scope(0,7)||'{"calendar_sweep":"month","error_code":"partial_calendar","http_status":403}'));
select is((select r->>'status' from results where label='partial'),'partial','accepted partial is visible to operators');
select is((select source_status from pg_temp.event('observed')),'live','successful observations from a partial run are ingested');
select is((select missing_runs from pg_temp.event('soon')),1::smallint,'one absence within the proven read interval');
select is((select missing_runs from pg_temp.event('boundary')),0::smallint,'exclusive upper boundary at midnight in the source timezone');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'unread future month is untouched');
select ok((select last_success_at=now()-interval '12 hours' and content_hash='previous' and consecutive_failures=1
             from public.sources where slug='calendar-proof'),'partial does not mark the whole source fresh or overwrite validators');
select is(pg_temp.grant_source()#>>'{source,last_calendar_sweep_failed}','true','failed monthly sweep requests short refresh next');
select is((select http_status from public.source_runs where id=(select (r->>'run_id')::uuid from results where label='partial')),403::smallint,'actual refusal retained');
select is(pg_temp.batch('[]',pg_temp.scope(0,7)||'{"calendar_sweep":"week"}')->>'status','ok','successful empty week accepted independently of wide run counts');
select is(pg_temp.grant_source()#>>'{source,last_calendar_sweep_failed}','false','successful short sweep clears fallback marker');
select is(pg_temp.batch('[]',pg_temp.scope(0,7))->>'gone','1','third proven absence retires the missing near-term event');
select is((select source_status from pg_temp.event('boundary')),'live','event beyond the end is still live');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'three scoped runs did not increment a far date');

select is(pg_temp.batch('[]')->>'status','ok','legacy reader accepted');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'legacy reader cannot infer negative coverage');
select is(pg_temp.batch('[]',pg_temp.scope(0,0))->>'gone','0','capped collection can submit observations only');
select throws_ok($$select pg_temp.batch('[]',pg_temp.scope(4,2))$$,'22023','invalid_input','reversed bounds rejected');
select throws_ok($$select pg_temp.batch('[]','{"covered_from":"2027-02-30","covered_until":"2027-03-01"}')$$,'22023','invalid_input','invalid dates rejected');
select throws_ok($$select pg_temp.batch('[]','{"error_code":"partial_calendar"}')$$,'22023','invalid_input','partial without scope rejected');
select is(pg_temp.batch('[]','{"status":"http_error","http_status":429,"calendar_sweep":"quarter"}')->>'status','http_error','failed first page remains a failure');
select is(pg_temp.grant_source()#>>'{source,last_calendar_sweep_failed}','true','first-page broad failure schedules a short fallback');

-- A held review uses exactly the originally certified range.
select is(pg_temp.batch((select jsonb_agg(pg_temp.item('prior'||i,2)) from generate_series(1,5)i),
                         pg_temp.scope(0,7))->>'status','ok','seed five near-term events for surge detection');
insert into results values ('hold',pg_temp.batch(jsonb_build_array(pg_temp.item('additional',4)),pg_temp.scope(0,7)));
select is((select r->>'status' from results where label='hold'),'anomaly','large actual drop inside the read range is still held');
select ok((select (h.summary->>'gone_candidates')::int=5 from public.held_runs h where run_id=(select (r->>'run_id')::uuid from results where label='hold')),
  'held summary excludes future dates outside the run');
select ok((select calendar_coverage=daterange(pg_temp.localday(0),pg_temp.localday(7),'[)') from public.source_runs
            where id=(select (r->>'run_id')::uuid from results where label='hold')),'hold persists its coverage for later review');

-- Use the very same application function as held-run approval.
select lives_ok($$
 select private.apply_items(s,h.run_id,'calendar-test',h.items) from public.sources s
 join public.held_runs h on h.source_id=s.id where h.run_id=(select (r->>'run_id')::uuid from results where label='hold')
$$,'held run applies after review with original coverage');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'held approval also preserves the unscanned event');

-- Expiring an old hold after more recent accepted partial data cannot demote the source.
select is(pg_temp.batch(jsonb_build_array(pg_temp.item('observed',3)),
           pg_temp.scope(0,0)||'{"error_code":"partial_calendar","http_status":403}')->>'status','partial','newer partial applies');
update public.held_runs set created_at=now()-interval '8 days' where run_id=(select (r->>'run_id')::uuid from results where label='hold');
select private.expire_held_runs();
select is((select decision from public.review_cards where held_run_id=(select (r->>'run_id')::uuid from results where label='hold')),
           'superseded','expired hold respects subsequently committed partial observations');
select is((select trust::text from public.sources where slug='calendar-proof'),'auto','superseded hold keeps original trust');

update public.sources set trust='review' where slug='calendar-proof';
insert into results values('partial-spike',pg_temp.batch((select jsonb_agg(pg_temp.item('spike'||i,4)) from generate_series(1,30)i),
   pg_temp.scope(0,0)||'{"error_code":"partial_calendar","http_status":429}'));
select ok((select r->>'status'='anomaly' and r->'reasons' ? 'new_surge' from results where label='partial-spike'),
          'observation-only partial spike still enters review');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'anomaly never alters the far date');
select ok(not exists(select 1 from public.source_events where external_key='spike30'),'held observations stay uncommitted');

create temp table retry_grant as select pg_temp.grant_source()->>'grant' as token;
select public.svc_ingest_batch(token,jsonb_build_object('status','ok','started_at',now())||pg_temp.scope(0,0),'[]') from retry_grant;
select throws_ok($$select public.svc_ingest_batch(token,jsonb_build_object('status','ok','started_at',now())||pg_temp.scope(0,0),'[]') from retry_grant$$,
                 'P0001','grant_used','replaying a submitted batch cannot mark absences twice');
-- Different calendar weeks can each cover the same occurrence.
update public.sources set trust='auto' where slug='calendar-proof';
select is(pg_temp.batch(jsonb_build_array(pg_temp.item('rolling',24)),pg_temp.scope(20,27))->>'new','1','seed sparse calendar');
select is(pg_temp.batch('[]',pg_temp.scope(20,27))->>'status','ok','first empty rolling week applies');
select is(pg_temp.batch('[]',pg_temp.scope(21,28))->>'status','ok','second overlapping empty week applies');
select ok((pg_temp.batch('[]',pg_temp.scope(22,29))->'reasons') ? 'found_zero',
          'third overlapping empty week for a sparse calendar requires review');
select is((select source_status from pg_temp.event('rolling')),'live','rolling zero guard protects the previously seen event');

update public.sources set last_quarter_sweep_at=now()-interval '40 days' where slug='calendar-proof';
select is(pg_temp.batch('[{}]',pg_temp.scope(0,90)||'{"calendar_sweep":"quarter"}')->>'status','partial',
          'invalid observation marks broad sweep incomplete');
select ok((select last_quarter_sweep_at=now()-interval '40 days' and last_calendar_sweep_failed from public.sources
         where slug='calendar-proof'),'server-side validation failure preserves sweep timestamp and requests short retry');
select is(pg_temp.batch('[]',pg_temp.scope(0,0)||'{"calendar_sweep":"quarter"}')->>'status','ok',
          'successful positive-only collection is distinct from an invalid batch');
select ok((select last_quarter_sweep_at=now() and not last_calendar_sweep_failed from public.sources
         where slug='calendar-proof'),'complete positive-only read advances sweep timestamp');

create temp table out_of_order as select pg_temp.grant_source()->>'grant' as older;
update private.ingest_grants set issued_at=now()-interval '1 minute'
  where token_hash=(select extensions.digest(older,'sha256') from out_of_order);
select pg_temp.batch(jsonb_build_array(pg_temp.item('order-check',30)),pg_temp.scope(0,0));
select throws_ok($$select public.svc_ingest_batch(older,jsonb_build_object('status','ok','started_at',now())
                   ||pg_temp.scope(29,31),'[]') from out_of_order$$,
                 'P0001','grant_superseded','a late older grant cannot undo a more recent submitted read');
select is((select missing_runs from pg_temp.event('order-check')),0::smallint,'late response cannot advance missing counter');

-- Old clients capped all fixed feeds at 120 days and omitted coverage. Simulate
-- data already created by a newer reader and a hold from before the migration.
update public.source_events set starts_at=now()+interval '244 days' where id=(select id from pg_temp.event('far'));
update public.sources set family='ics_eventsmanager' where slug='calendar-proof';
select is(pg_temp.batch(jsonb_build_array(pg_temp.item('order-check',30)))->>'status','ok','legacy fixed feed accepted');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'legacy fixed feed cannot age previously announced distant event');
select lives_ok($$
 select private.apply_items(s,r.id,'old-fixed','[]') from public.sources s
 join public.source_runs r on r.source_id=s.id where s.slug='calendar-proof' and r.calendar_coverage is null limit 1
$$,'legacy held approval applies its original read horizon');
select is((select missing_runs from pg_temp.event('far')),0::smallint,'legacy held approval also protects distant announcement');
-- A complete fixed inventory can reconcile explicitly announced distant events
-- in the same response. Markers never authorize deeper calendar page traversal.
update public.sources set slug='previous-calendar-proof' where slug='calendar-proof';
insert into public.sources(slug,name,homepage_url,allowed_hosts,family,class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config)
select 'calendar-proof',name,homepage_url,allowed_hosts,'ics_civicplus',class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config
from public.sources where slug='previous-calendar-proof';
create function pg_temp.inventory() returns jsonb language sql as $$
  select pg_temp.scope(0,367) || '{"inventory_complete":true}'
$$;
select throws_ok($$select pg_temp.batch('[]',pg_temp.scope(0,367))$$,'22023','invalid_input','long scope requires an explicit full inventory');
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory()||'{"calendar_sweep":"quarter"}')$$,
 '22023','invalid_input','an inventory cannot authorize a long discovery sweep');
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory()||'{"error_code":"partial_calendar"}')$$,
 '22023','invalid_input','an incomplete category collection cannot certify inventory');
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory()||pg_temp.scope(0,368))$$,
 '22023','invalid_input','end beyond one year of announcements rejected');
select throws_ok($$select pg_temp.batch('[]',pg_temp.scope(0,7)||'{"inventory_series_complete":true}')$$,
 '22023','invalid_input','series marker requires complete inventory');
update public.sources set family='html_finalsite' where slug='calendar-proof';
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory())$$,
 '22023','invalid_input','paged calendar cannot assert full fixed inventory');
update public.sources set family='ics_civicplus' where slug='calendar-proof';

create function pg_temp.known() returns jsonb language sql as $$
 select jsonb_build_array(pg_temp.item('ongoing',4))
$$;
-- The announcement window counts 366 days in private.region_tz(), while this source counts days in New York, whose date is
-- already one day ahead from 21:00 to midnight Pacific. Name the window's last day in the source's own day numbers.
create function pg_temp.last_day() returns int language sql stable as $$
  select (now() at time zone private.region_tz())::date + 366 - pg_temp.localday(0)
$$;
select is(pg_temp.batch(pg_temp.known() || jsonb_build_array(pg_temp.item('festival',pg_temp.last_day()),
  pg_temp.item('series-show',246)||'{"seriesUid":"concerts"}'),pg_temp.inventory())->>'new','3',
  'whole CivicPlus feed accepts announcements and explicit series dates');
select is(pg_temp.batch(pg_temp.known(),pg_temp.scope(0,0)||'{"error_code":"partial_calendar"}')->>'status','partial',
  'incomplete subset accepts positive evidence');
select is((select missing_runs from pg_temp.event('festival')),0::smallint,'category failure protects distant festival');
select is(pg_temp.batch(pg_temp.known()||'[{}]',pg_temp.inventory())->>'status','partial','invalid item voids inventory authority');
select is((select missing_runs from pg_temp.event('festival')),0::smallint,'invalid row also protects other distant dates');
select pg_temp.batch(pg_temp.known(),pg_temp.inventory()) from generate_series(1,3);
select is((select source_status from pg_temp.event('festival')),'gone','three complete inventory reads retire missing day-366 announcement');
select is((select missing_runs from pg_temp.event('series-show')),0::smallint,'mixed rule feed never ages unexpanded series dates');
select pg_temp.batch(pg_temp.known(),pg_temp.inventory()||'{"inventory_series_complete":true}') from generate_series(1,3);
select is((select source_status from pg_temp.event('series-show')),'gone','a complete explicit inventory retires a distant removed series date');

-- Held replay must use the same series cutoff as its anomaly comparison.
select pg_temp.batch(pg_temp.known() || (select jsonb_agg(pg_temp.item('whole-' || i,240+i)) from generate_series(1,4)i)
 || jsonb_build_array(pg_temp.item('series-show',246)||'{"seriesUid":"concerts"}'),pg_temp.inventory());
insert into results values ('mixed-inventory-hold',pg_temp.batch(pg_temp.known(),pg_temp.inventory()));
select is((select r->>'status' from results where label='mixed-inventory-hold'),'anomaly','sharp drop in complete inventory is held');
select ok((select (h.summary->>'gone_candidates')::int=4 from public.held_runs h
  where run_id=(select (r->>'run_id')::uuid from results where label='mixed-inventory-hold')),'held counts exclude unexpanded series');
select private.apply_items(s,h.run_id,'mixed-inventory',h.items) from public.sources s join public.held_runs h on h.source_id=s.id
 where h.run_id=(select (r->>'run_id')::uuid from results where label='mixed-inventory-hold');
select is((select missing_runs from pg_temp.event('whole-1')),1::smallint,'held inventory replays distant missing one-offs');
select is((select missing_runs from pg_temp.event('series-show')),0::smallint,'held inventory preserves its shorter series boundary');
-- 304 responses cannot supply the next strike for a withdrawn listing.
update public.sources set slug='previous-inventory-proof' where slug='calendar-proof';
insert into public.sources(slug,name,homepage_url,allowed_hosts,family,class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config,
  etag,last_modified)
select 'calendar-proof',name,homepage_url,allowed_hosts,'ics_eventsmanager',class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config,'old','old'
from public.sources where slug='previous-inventory-proof';
create function pg_temp.validators() returns jsonb language sql as $$
  select (g#>'{source,etag}') || (g#>'{source,last_modified}') from pg_temp.grant_source() g
$$;
create function pg_temp.conditional_batch(items jsonb) returns jsonb language sql as $$
  select pg_temp.batch(items,pg_temp.inventory()||'{"etag":"abc","last_modified":"Mon, 02 Nov 2026 17:00:00 GMT"}')
$$;
select is(pg_temp.validators(),'[null,null]'::jsonb,'first inventory bypasses validators saved by legacy reader');
select pg_temp.conditional_batch(pg_temp.known() || jsonb_build_array(pg_temp.item('conditional-festival',243)));
select is(pg_temp.validators(),'["abc","Mon, 02 Nov 2026 17:00:00 GMT"]'::jsonb,'stable complete feed uses its validators');
select pg_temp.conditional_batch(pg_temp.known());
select is(pg_temp.validators(),'[null,null]'::jsonb,'first pending withdrawal requires a fresh response body');
select pg_temp.conditional_batch(pg_temp.known());
select is(pg_temp.validators(),'[null,null]'::jsonb,'next poll can confirm the second pending withdrawal');
select is(pg_temp.conditional_batch(pg_temp.known())->>'gone','1','unchanged feed body confirms the third withdrawal');
select is(pg_temp.validators(),'["abc","Mon, 02 Nov 2026 17:00:00 GMT"]'::jsonb,'validators resume after withdrawal completes');
update public.sources set last_inventory_at=now()-interval '8 days' where slug='calendar-proof';
select is(pg_temp.validators(),'[null,null]'::jsonb,'periodic full response refreshes events entering the rolling horizon');

-- A complete mixed ICS feed certifies distant withdrawals for UIDs without
-- an active rule. A removed override of an active rule can revert to that slot.
create function pg_temp.rules() returns jsonb language sql as $$
 select pg_temp.inventory() || jsonb_build_object('inventory_rule_hashes',
   jsonb_build_array(encode(extensions.digest('concert#west','sha256'),'hex')))
$$;
create function pg_temp.rid(day int) returns text language sql as $$
 select to_char(pg_temp.localday(day),'YYYYMMDD') || 'T170000Z'
$$;
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory()||'{"inventory_rule_hashes":["raw-calendar-uid"]}')$$,
 '22023','invalid_input','rule evidence accepts only digests');
select throws_ok($$select pg_temp.batch('[]',pg_temp.rules()||'{"inventory_series_complete":true}')$$,
 '22023','invalid_input','rule-bearing and rule-free markers cannot be combined');
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory()||jsonb_build_object('inventory_rule_hashes',
 (select jsonb_agg(encode(extensions.digest(i::text,'sha256'),'hex')) from generate_series(1,257)i)))$$,
 '22023','invalid_input','rule evidence is bounded');
select pg_temp.conditional_batch(pg_temp.known() || jsonb_build_array(
  pg_temp.item('ended#'||pg_temp.rid(241),241)||'{"seriesUid":"ended"}',
  pg_temp.item('concert#west#'||pg_temp.rid(242),242)||'{"seriesUid":"concert#west"}',
  pg_temp.item('concert#west#'||pg_temp.rid(243),6)||'{"seriesUid":"concert#west"}',
  pg_temp.item('concert#west#'||pg_temp.rid(244),244)));
select pg_temp.batch(pg_temp.known(),pg_temp.rules()) from generate_series(1,3);
select is((select source_status from pg_temp.event('ended#'||pg_temp.rid(241))),'gone','unrelated live rule cannot mask withdrawn distant series date');
select is((select missing_runs from pg_temp.event('concert#west#'||pg_temp.rid(242))),0::smallint,'possible rule-generated replacement for distant RDATE stays protected');
select is((select missing_runs from pg_temp.event('concert#west#'||pg_temp.rid(243))),0::smallint,'override moved into this week retains its distant original slot protection');
select is((select missing_runs from pg_temp.event('concert#west#'||pg_temp.rid(244))),0::smallint,'previously detached override without series ID retains its own rule protection');
select pg_temp.batch(pg_temp.known() || (select jsonb_agg(pg_temp.item('extra'||i,260+i)) from generate_series(1,4)i),pg_temp.rules());
insert into results values ('rule-hashes-hold',pg_temp.batch(pg_temp.known(),pg_temp.rules()));
select ok((select h.summary->>'gone_candidates'='4' and cardinality(r.calendar_rule_hashes)=1 from public.held_runs h join public.source_runs r on r.id=h.run_id
 where h.run_id=(select (r->>'run_id')::uuid from results where label='rule-hashes-hold')),'held run stores the same bounded rule evidence used to count candidates');
select private.apply_items(s,h.run_id,'mixed-rules',h.items) from public.sources s join public.held_runs h on h.source_id=s.id
 where h.run_id=(select (r->>'run_id')::uuid from results where label='rule-hashes-hold');
select is((select missing_runs from pg_temp.event('concert#west#'||pg_temp.rid(243))),0::smallint,'held replay respects original recurrence slot');

-- Elfsight can certify only the known complete boot-data mapper.
update public.sources set slug='previous-conditional-proof' where slug='calendar-proof';
insert into public.sources(slug,name,homepage_url,allowed_hosts,family,class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config)
select 'calendar-proof',name,homepage_url,allowed_hosts,'elfsight',class,trust,enabled,cadence,
  ingest_disposition,allowed_methods,terms_url,terms_hash,terms_reviewed_by,terms_reviewed_at,terms_recheck_at,config
from public.sources where slug='previous-conditional-proof';
select throws_ok($$select pg_temp.batch('[]',pg_temp.inventory())$$,'22023','invalid_input','Elfsight requires the complete boot-data mapper');
update public.sources set config=config||'{"mapper":"manual_elfsight"}' where slug='calendar-proof';
select is(pg_temp.batch(pg_temp.known()||jsonb_build_array(pg_temp.item('widget-announcement',240)),pg_temp.inventory())->>'new','2','complete widget stores distant one-off');
select pg_temp.batch(pg_temp.known(),pg_temp.scope(0,0)||'{"error_code":"partial_calendar"}');
select pg_temp.batch(pg_temp.known());
select is((select missing_runs from pg_temp.event('widget-announcement')),0::smallint,'partial and legacy widget readers never age distant announcement');
select pg_temp.batch(pg_temp.known(),pg_temp.inventory()) from generate_series(1,3);
select is((select source_status from pg_temp.event('widget-announcement')),'gone','three verified complete widget inventories retire withdrawn distant announcement');

-- Pick a real timezone where midnight occurred within the last 90 minutes, so
-- a valid (<2 hour old) run can start on yesterday's date regardless of test time.
update public.sources set config=config || jsonb_build_object('tz',(select name from pg_timezone_names
  where (now() at time zone name)::time < time '01:30' order by name limit 1)) where slug='calendar-proof';
select lives_ok($$
  select pg_temp.batch(pg_temp.known(),jsonb_build_object('started_at',now()-interval '100 minutes',
    'inventory_complete',true,'covered_from', (now() at time zone (config->>'tz'))::date,
    'covered_until',(now() at time zone (config->>'tz'))::date + 367)) from public.sources where slug='calendar-proof'
$$,'whole inventory read after local midnight can certify the entire last announced day');
select * from finish();
rollback;
