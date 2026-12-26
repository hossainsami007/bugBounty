# Phase 10D.1 local preflight

Use Windows PowerShell under the provisioning Windows account. Use Docker Desktop in Linux-container mode, local postgres:17, Git, tar.exe, Node, the existing root ts-node dependencies and frontend node_modules. The frontend snapshot uses a junction to those dependencies. Keep them available. Use only synthetic data. Leave Besu and the audit worker offline.

## First installation only (already completed here)

Use this block only on a fresh machine with the same D: layout, these helpers and installed dependencies. Stop on any error. Existing resources or a partial initialization require inspection. Never remove resources to force a retry.

The reviewed application commit is a325084e87573a1fc1a911acce4657326d6251ed. The setup checkout may advance on thesis/supply-chain-setup at https://github.com/hossainsami007/bugBounty.git. Keep the reviewed commit available as an ancestor of HEAD, including in shallow clones. The helper checks the working root, exact HTTPS origin, branch, commit object and ancestry. The archive always uses the full reviewed ID for the frontend, migrations and approval script. Metadata parent identifies that snapshot and setupHead records the checkout HEAD independently. Local helper edits are not captured by setupHead. Use a clean committed copy for a repeat installation. Keep installed dependencies consistent with the snapshot lockfiles.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
git status -sb -uall
git rev-parse HEAD
node .\scripts\demo\phase10d1.cjs snapshot-check
if ($LASTEXITCODE) { throw 'Snapshot verification failed' }
docker version
docker image inspect postgres:17 --format '{{.Id}}'
node .\scripts\demo\phase10d1.cjs init
~~~

The dedicated container thesis-demo10d1-pg uses network thesis-demo10d1-net and volume thesis-demo10d1-data. Only 127.0.0.1:55432 serves thesis_supply_demo10d1. Leave development port 5432 alone. Initialization starts PostgreSQL and applies 001 through 012 once. Check the new installation with check, then db-stop before following routine startup. Never run the development migration or compose commands here.

D:\Thesis\SupplyDemo10D1 contains the pinned source snapshot, private configuration and backups. Protect private and backups under the operator account. Keep configuration out of Git and terminal output. The launcher supplies DATABASE_URL, AUTH_SESSION_SECRET and PROCUREMENT_DATASET_NAMESPACE to the frontend. Each installation generates a unique namespace. Preserve it with the database. No public environment setting is needed for the injected wallet. Use a separate browser profile because cookies can cross ports on the same host. Avoid the ordinary development launcher and inherited dotenv files.

## Required one-time correction for the original installation

The provisioned database and original archives predate the pending-registration trigger. The original portal could insert verified=true or a verification timestamp directly. Normal registration explicitly inserts false and sometimes a NULL timestamp. The demo-only trigger requires both pending values on every new participant. Approval remains a separate operator update. Existing records are untouched. Review any existing approved records separately before relying on their provenance.

Fresh init installs the guard automatically. For the existing installation only, keep the frontend stopped. Review the exact transactional SQL with the following command. It restricts UPDATE to updated_at, revokes DELETE and installs demo_ops.require_pending_registration and demo_pending_registration. Printing it has no database effect.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
node .\scripts\demo\phase10d1.cjs guard-sql
~~~

The following adjustment is pending and was tested only on a disposable restore. Run only in a separately authorized maintenance window. The old database fails the new guard check until upgraded. Do not run init again. Keep the original archive.

~~~powershell
$homeDemo = 'D:\Thesis\SupplyDemo10D1'
if (Test-Path "$homeDemo\running") { throw 'Stop the portal first' }
$meta = Get-Content "$homeDemo\private\identity.json" -Raw | ConvertFrom-Json
$target = docker inspect thesis-demo10d1-pg | ConvertFrom-Json
if ($LASTEXITCODE -or !$meta.id -or $target.Id -ne $meta.id -or $target.Config.Labels.'thesis.demo' -ne $meta.namespace -or $target.Image -ne $meta.image -or $target.Mounts.Name -notcontains 'thesis-demo10d1-data') { throw 'Demo identity mismatch' }
if (!$target.State.Running) {
    docker start $meta.id
    if ($LASTEXITCODE) { throw 'Startup failed' }
}
$client = @('exec','-i',$meta.id,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','demo_operator','-d','thesis_supply_demo10d1')
$marker = "SELECT namespace FROM demo_ops.probe WHERE label='Synthetic restart witness'" | docker @client
if ($LASTEXITCODE -or $marker -ne $meta.namespace) { throw 'Check readiness and identity before retrying' }
$guard = node .\scripts\demo\phase10d1.cjs guard-sql
if ($LASTEXITCODE -or !$guard) { throw 'Guard generation failed' }
$guard | docker @client
if ($LASTEXITCODE) { throw 'Guard installation failed' }
node .\scripts\demo\phase10d1.cjs check
if ($LASTEXITCODE) { throw 'Check failed' }
node .\scripts\demo\phase10d1.cjs backup
~~~

Wait for PostgreSQL readiness if the marker query fails during startup. Require pending_guard=true and can_approve=false. Verify and retain the new archive checksum separately. Stop with db-stop after backup verification. The portal still has column INSERT permission for explicit pending values. The trigger enforces their contents. Catalog checks verify trigger wiring and privileges. Retest actual rejection after any changes to the function.

## Routine startup

Start Docker Desktop and wait for the daemon. In PowerShell A run each line separately. Stop on any nonzero exit, identity mismatch or unexpected port binding.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
docker version
node .\scripts\demo\phase10d1.cjs db-start
node .\scripts\demo\phase10d1.cjs check
node .\scripts\demo\phase10d1.cjs app
~~~

Leave A open. After readiness, use PowerShell B.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
node .\scripts\demo\phase10d1.cjs probe
node .\scripts\demo\phase10d1.cjs operator-check
~~~

Expect http://127.0.0.1:3100/ to load, both guest dashboards to redirect to sign-in and both orders APIs to reject guests. The operator check tests rejection of an unknown address in both roles. The one-time registration-check already issued two unsigned synthetic challenges on the empty installation. Do not repeat it. No application account was approved.

## Future approved interactive session only

Use separate synthetic MetaMask accounts for buyer and supplier. Select the correct registration role and sign the local challenge. Registration leaves approval pending. The trusted operator must independently verify the participant, active status, public address and role before using scripts/admin/verifyCompany.ts through this wrapper. Run only the applicable command per reviewed account in B. Never enter a key or seed phrase.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
$buyer = Read-Host 'Reviewed buyer public address'
node .\scripts\demo\phase10d1.cjs approve $buyer
~~~

~~~powershell
$supplier = Read-Host 'Reviewed supplier public address'
node .\scripts\demo\phase10d1.cjs approve $supplier --supplier
~~~

The operator checks role and active status under a row lock. Never update approval flags manually. After approval sign a fresh login challenge. Buyers use /supply-chain/buyer/dashboard. Suppliers without a profile complete /supply-chain/supplier/register with maximum units per order before /supply-chain/supplier/dashboard. Log out before changing identity. Never enable RPC, deploy contracts or run the historical integration harness as a startup step.

## Shutdown and backup

In B request shutdown and wait for A to report completion. If the marker persists, investigate the frontend before continuing.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
node .\scripts\demo\phase10d1.cjs stop-app
Test-Path -LiteralPath 'D:\Thesis\SupplyDemo10D1\running'
~~~

Once False, keep PostgreSQL running for backup. Compare the hash to the printed checksum. Stop on any backup error.

~~~powershell
node .\scripts\demo\phase10d1.cjs check
node .\scripts\demo\phase10d1.cjs backup
$dump = Get-ChildItem 'D:\Thesis\SupplyDemo10D1\backups' -Filter '*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Get-FileHash -LiteralPath $dump.FullName -Algorithm SHA256
node .\scripts\demo\phase10d1.cjs db-stop
docker inspect thesis-demo10d1-pg --format '{{.State.Status}} {{.HostConfig.RestartPolicy.Name}}'
~~~

Expect exited and no automatic restart. Keep Docker Desktop available for other services. Preserve the named volume, protected configuration and a protected copy of each required archive. Never restore over either existing database.

## Disposable restore rehearsal (completed)

This procedure targets the specific 81,625-byte preflight archive. For a later backup, obtain its independently recorded SHA-256 and update the expected dataset and row checks first. Use the provisioning account and local Docker Desktop. Run in one PowerShell session. No demo startup is required.

The custom database dump contains object owners and object grants. It omits cluster roles, login secrets and the database CONNECT policy because the backup command did not include database creation. The test image bootstraps demo_operator as cluster superuser and database owner. Recreate demo_portal without a password and reconstruct CONNECT separately. Trust authentication is confined to this disposable container with networking disabled, TCP listening disabled, no published ports and no host mounts. Never use this authentication setting for a persistent service.

~~~powershell
Set-Location -LiteralPath 'D:\Thesis\bugBounty'
$archive = Get-ChildItem 'D:\Thesis\SupplyDemo10D1\backups' -Filter '*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$expected = 'B1FB253336FCA1A3CB3E057751434F0A3B55D5F23A07FE82BC6FA460A8CDCBDC'
if (!$archive -or (Get-FileHash $archive.FullName).Hash -ne $expected) { throw 'Archive mismatch' }
$image = 'sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf'
$db = 'thesis_supply_demo10d1'
function Assert-Native { if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE)" } }
$c = docker run --pull=never -d --rm --network none --tmpfs /var/lib/postgresql/data:rw,size=512m --tmpfs /tmp:rw,size=32m -e POSTGRES_USER=demo_operator -e POSTGRES_DB=$db -e POSTGRES_HOST_AUTH_METHOD=trust $image postgres -c listen_addresses=
Assert-Native
if ($c -notmatch '^[a-f0-9]{64}$') { throw 'Unexpected container ID' }
try {
    $psql = @('exec','-i',$c,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','demo_operator','-d',$db)
    foreach ($attempt in 1..60) {
        docker exec $c pg_isready -q -U demo_operator -d $db
        if ($LASTEXITCODE -eq 0 -and (docker exec $c cat /proc/1/comm) -eq 'postgres') { break }
        Start-Sleep -Seconds 1
    }
    Assert-Native
    $file = '/var/lib/postgresql/demo.dump'
    docker cp $archive.FullName ("{0}:{1}" -f $c,$file)
    Assert-Native
    $copyHash = docker exec $c sha256sum $file
    Assert-Native
    if (($copyHash -split ' ')[0] -ne $expected) { throw 'Copy mismatch' }
    docker exec $c pg_restore -l $file | Out-Null
    Assert-Native
    "CREATE ROLE demo_portal LOGIN; REVOKE CONNECT ON DATABASE thesis_supply_demo10d1 FROM PUBLIC; GRANT CONNECT ON DATABASE thesis_supply_demo10d1 TO demo_portal;" | docker @psql
    Assert-Native
    docker exec $c pg_restore -U demo_operator -d $db --single-transaction --exit-on-error $file
    Assert-Native
    # Apply the same demo-only policy after restoring a pre-correction archive.
    # Also safe to reapply when a newer archive already includes the trigger.
    $guard = node .\scripts\demo\phase10d1.cjs guard-sql
    Assert-Native
    $guard | docker @psql
    Assert-Native
    Get-Content scripts/demo/catalog.sql -Raw | docker @psql
    Assert-Native
    $ledger = "select name||':'||sha256 from demo_ops.applied order by name" | docker @psql
    Assert-Native
    $files = Get-ChildItem D:\Thesis\SupplyDemo10D1\database\migrations -Filter '0??_*.sql' | Sort-Object Name | ForEach-Object { $_.Name+':'+(Get-FileHash $_.FullName).Hash.ToLowerInvariant() }
    if ($files.Count -ne 12 -or (Compare-Object $ledger $files)) { throw 'Migration mismatch' }
    @'
select * from demo_ops.probe;
select schemaname,tableowner,count(*) from pg_tables where schemaname in ('public','demo_ops') group by 1,2;
select format('select %L,count(*) from %I.%I;',tablename,schemaname,tablename) from pg_tables where schemaname in ('public','demo_ops') order by tablename \gexec
select encode(sha256(convert_to(string_agg(row_to_json(q)::text,E'\n' order by id),'UTF8')),'hex') from (select * from company_registration_challenges union all select * from tester_registration_challenges) q;
set role demo_portal;
select has_database_privilege(current_database(),'CONNECT'),has_schema_privilege('demo_ops','usage'),has_column_privilege('participants','updated_at','UPDATE'),has_column_privilege('participants','verified','UPDATE');
'@ | docker @psql
    Assert-Native
} finally {
    docker stop $c
    docker ps -a --filter "id=$c" --format '{{.ID}}'
}
~~~

Allow automatic removal to finish and repeat the filtered listing if necessary. Expect no matching ID. Never prune Docker or remove the original named volumes.

### Observed results

PostgreSQL 17.12 restored the archive in a single transaction with ownership and ACL processing enabled. The source and container SHA-256 matched. All 12 migration names and hashes matched the frozen SQL files. Public schema counts were 16 tables, 53 indexes, 74 constraints including 11 foreign keys, zero invalid indexes, zero unvalidated constraints and two enabled application triggers. All catalog safeguards passed. The operator owned 18 tables including two demo_ops tables, 55 indexes and 13 sequences.

The probe contained supply-demo-10d1-9f3726a8342a3def and Synthetic restart witness. There were 12 ledger rows, one marker and one unused registration challenge per role with distinct IDs and addresses. The 14 other public tables were empty. The combined challenge SHA-256 above was 86cab5ebb2c69e770e172debc7ce83cffaf4ccd153785f1754458f0e6ecbdfff. An independent data-only redump matched the archive after sorting table-qualified COPY rows, table headers and sequence settings (46 lines, SHA-256 e57edd6d4d7af8d15d5f9e3ef3b9300b972c8aee9ceafe325d1074bcd7681316). Raw dump order differed.

The portal returned true, false, true, false in the privilege query. It could read challenges, had no role memberships and could update only updated_at on participants. Check grants again after any schema change. The isolated container was removed. Neither original database was used as a restore target.

### Setup review

No embedded passwords or signing keys were found. Keep the operator account trusted. The wrapper uses a child environment allowlist, but child processes receive connection settings and inherited console output can expose errors. Avoid environment dumps, verbose SQL logging and shared transcripts. The operator uses the cluster administrator role. Restrict access to the launcher and protected directory.

Initialization creates resources in stages. A failure can leave partial resources. Inspect before retrying. The launcher stops the dedicated container and the portal removes its own process markers. Backup leaves a dump in the container temporary directory and requires protected external retention. Record the checksum separately at creation. The snapshot depends on existing dependency junctions, local image availability and Windows ACLs. The restore verified data and object permissions only. It did not recover session secrets or test password authentication.

## Focused permission validation

On an isolated PostgreSQL 17 restore the old portal inserted an approved row inside a rolled-back transaction. After the guard, both registration SQL shapes succeeded pending approval. Attempts to insert either approval field with evidence and to update either field failed. The operator approved both roles. The portal could read both active verified identities and insert login challenges. A new disposable dump restored with the guard intact and still denied preapproval. Synthetic rows were rolled back. These were database tests without signed wallet authentication. No persistent installation was upgraded.

## Execution boundary

Completed locally: preflight, controlled restarts, anonymous HTTP checks, unsigned challenges, rejection checks, archive inventory and isolated restoration. Approved wallet interactions, signed procurement, live chain identity, role changes and audit submission remain pending.
