// Windows only. No commands operate on a user-supplied container, database or volume.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const net = require("node:net");
const repo = path.resolve(__dirname, "../..");
const home = path.resolve(repo, "../SupplyDemo10D1");
const vault = path.join(home, "private");
const app = path.join(home, "frontend");
const config = path.join(vault, "identity.json");
const container = "thesis-demo10d1-pg";
const volume = "thesis-demo10d1-data";
const network = "thesis-demo10d1-net";
const database = "thesis_supply_demo10d1";
const owner = "demo_operator";
const port = 55432;
const web = 3100;
const host = "127.0.0.1";
const image = "postgres:17";
const action = process.argv[2];
const baseline = "a325084e87573a1fc1a911acce4657326d6251ed";
function reviewedSnapshot() {
  const setupHead = git("rev-parse","HEAD");
  check(fs.realpathSync(git("rev-parse","--show-toplevel")) === fs.realpathSync(repo) &&
    git("remote","get-url","origin") === "https://github.com/hossainsami007/bugBounty.git" &&
    git("branch","--show-current") === "thesis/supply-chain-setup", "Unexpected repository or branch");
  check(git("rev-parse","--verify",baseline+"^{commit}") === baseline, "Reviewed snapshot unavailable");
  git("merge-base","--is-ancestor",baseline,setupHead);
  return {parent:baseline, setupHead};
}

// Registration routes explicitly insert FALSE and sometimes NULL. Column grants
// alone cannot constrain these values. Approval is a separate operator UPDATE.
const guard = `
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'thesis_supply_demo10d1' OR current_user <> 'demo_operator'
     OR NOT EXISTS (SELECT FROM demo_ops.probe WHERE label='Synthetic restart witness') THEN
    RAISE EXCEPTION 'Expected the isolated demonstration database and operator';
  END IF;
END $$;
REVOKE UPDATE, DELETE ON public.participants FROM demo_portal;
REVOKE UPDATE (verified, verified_at) ON public.participants FROM demo_portal;
GRANT UPDATE (updated_at) ON public.participants TO demo_portal;
CREATE OR REPLACE FUNCTION demo_ops.require_pending_registration() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.verified IS DISTINCT FROM FALSE OR NEW.verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'Registration requires pending approval' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER demo_pending_registration BEFORE INSERT ON public.participants
FOR EACH ROW EXECUTE FUNCTION demo_ops.require_pending_registration();
COMMIT;
`;
const file = name => path.join(vault, name);
const random = () => randomBytes(32).toString("hex");
const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
function check(ok, detail) { if (!ok) throw new Error(detail); }
function exec(cmd, args, input) {
  return execFileSync(cmd, args, { cwd: repo, input, encoding: "utf8", windowsHide: true,
    stdio: ["pipe","pipe","pipe"], timeout: 120000 }).trim();
}
const git = (...args) => exec("git", ["--no-optional-locks", ...args]);
const docker = (...args) => exec("docker", args);
function sql(query) {
  return exec("docker", ["exec","-i",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U",owner,
    "-d",database], query);
}
async function checkPort(p) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(p, host, () => probe.close(resolve));
  });
}
function verifyContainer(meta) {
  const item = JSON.parse(docker("inspect","--format","{{json .}}",container));
  const mount = item.Mounts.find(v => v.Destination === "/var/lib/postgresql/data");
  check(item.Id === meta.id && item.Image === meta.image && mount?.Name === volume &&
    item.Config.Labels["thesis.demo"] === meta.namespace &&
    item.HostConfig.PortBindings["5432/tcp"]?.length === 1 &&
    item.HostConfig.PortBindings["5432/tcp"][0].HostIp === host &&
    item.HostConfig.PortBindings["5432/tcp"][0].HostPort === String(port), "Unexpected container binding");
  return item.State.Running;
}
async function ready(meta) {
  check(verifyContainer(meta),"Start the demonstration database first");
  for (let i=0; i<60; i++) {
    if (docker("inspect","--format","{{.State.Health.Status}}",container) === "healthy") {
      check(sql("SELECT current_database()") === database,"Wrong database");
      return;
    }
    await new Promise(resolve => setTimeout(resolve,1000));
  }
  throw new Error("Database is not healthy");
}
function scripts() {
  const dir = path.join(home, "database/migrations");
  const files = fs.readdirSync(dir).filter(name=>/^\d{3}_.*\.sql$/.test(name)).sort();
  check(files.length===12 && files.every((f,i)=>Number(f.slice(0,3))===i+1),"Unexpected migration sequence");
  return files.map(name=>{
    const body=fs.readFileSync(path.join(dir,name));
    return {name,body,hash:checksum(body)};
  });
}
async function initialize() {
  check(!fs.existsSync(home),"Existing demo directory. Use db-start and check, never re-initialize.");
  check(!docker("ps","-a","--format","{{.Names}}").split(/\s+/).includes(container) &&
        !docker("volume","ls","--format","{{.Name}}").split(/\s+/).includes(volume) &&
        !docker("network","ls","--format","{{.Name}}").split(/\s+/).includes(network),"Docker name collision");
  const {parent,setupHead} = reviewedSnapshot();
  await checkPort(port);
  await checkPort(web);
  const imageId = docker("image","inspect",image,"--format","{{.Id}}");
  fs.mkdirSync(home);
  const sid = exec("whoami",["/user","/fo","csv","/nh"]).match(/S-1-[0-9-]+/)[0];
  exec("icacls",[home,"/inheritance:r","/grant:r","*"+sid+":(OI)(CI)F","*S-1-5-18:(OI)(CI)F"]);
  fs.mkdirSync(vault);
  fs.mkdirSync(path.join(home,"backups"));
  const snapshot=path.join(home,"source.tar");
  exec("git",["archive","--format=tar","--output="+snapshot,parent,"frontend/src","frontend/public",
    "frontend/package.json","frontend/package-lock.json","frontend/tsconfig.json","frontend/next.config.ts",
    "frontend/postcss.config.mjs","database/migrations","scripts/admin/verifyCompany.ts"]);
  exec("tar.exe",["-xf",snapshot,"-C",home]);
  fs.symlinkSync(path.join(repo,"frontend/node_modules"),path.join(app,"node_modules"),"junction");
  const migrations=scripts();
  const namespace="supply-demo-10d1-"+random().slice(0,16);
  for (const name of ["cluster","portal","session"]) fs.writeFileSync(file(name),random(),{flag:"wx"});
  const label="thesis.demo="+namespace;
  docker("network","create","--label",label,network);
  docker("volume","create","--label",label,volume);
  const id=docker("run","-d","--pull=never","--name",container,"--network",network,
    "--label",label,"-p",host+":"+port+":5432",
    "--restart=no","--mount","type=volume,src="+volume+",dst=/var/lib/postgresql/data",
    "--mount","type=bind,src="+file("cluster")+",dst=/run/secrets/demo,readonly",
    "-e","POSTGRES_PASSWORD_FILE=/run/secrets/demo","-e","POSTGRES_USER="+owner,"-e","POSTGRES_DB="+database,
    "--health-cmd","pg_isready -h 127.0.0.1 -U "+owner+" -d "+database,"--health-interval=2s",
    "--health-timeout=3s","--health-retries=35",imageId);
  const meta={parent, setupHead, namespace, id, image:imageId, database, host, port, web};
  fs.writeFileSync(config,JSON.stringify(meta),{flag:"wx"});
  await ready(meta);
  check(sql("SELECT count(*) FROM pg_tables WHERE schemaname='public'")==="0","Database is not empty");
  sql("CREATE SCHEMA demo_ops; CREATE TABLE demo_ops.applied(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz DEFAULT now()); CREATE TABLE demo_ops.probe(namespace text PRIMARY KEY, label text NOT NULL);");
  for (const {body,name,hash} of migrations) {
    check(/^\d{3}_[a-z0-9_]+\.sql$/.test(name),"Unexpected filename");
    sql(body);
    sql("INSERT INTO demo_ops.applied(name,sha256) VALUES ('"+name+"','"+hash+"')");
    console.log("Applied",name);
  }
  sql("CREATE ROLE demo_portal LOGIN PASSWORD '"+fs.readFileSync(file("portal"),"utf8")+"'");
  sql("REVOKE CONNECT ON DATABASE "+database+" FROM PUBLIC; GRANT CONNECT ON DATABASE "+database+" TO demo_portal; " +
    "GRANT USAGE ON SCHEMA public TO demo_portal; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO demo_portal; " +
    "GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO demo_portal; " +
    "REVOKE UPDATE,DELETE ON participants,procurement_audit_outbox,procurement_audit_submission_history FROM demo_portal; " +
    "GRANT UPDATE(updated_at) ON participants TO demo_portal;" +
    "INSERT INTO demo_ops.probe VALUES ('"+namespace+"','Synthetic restart witness')");
  sql(guard);
  console.log("Initialized",database,namespace);
  await validate(meta);
}
async function validate(meta) {
  await ready(meta);
  check(sql("SELECT namespace FROM demo_ops.probe WHERE label='Synthetic restart witness'")===meta.namespace,"Restart marker mismatch");
  const list=scripts();
  check(sql("SELECT name||':'||sha256 FROM demo_ops.applied ORDER BY name").split(/\r?\n/).join("|")===
    list.map(m=>m.name+":"+m.hash).join("|"),"Migration ledger mismatch");
  const tables = new Set(["participants_onchain_legacy"]);
  const indexes = new Set();
  for (const {body} of list) {
    for (const [,n] of body.toString().matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/ig)) tables.add(n);
    for (const [,n] of body.toString().matchAll(/CREATE (?:UNIQUE )?INDEX(?: IF NOT EXISTS)?\s+(\w+)/ig)) indexes.add(n);
  }
  for (const [names,kind] of [[tables,"r"],[indexes,"i"]]) {
    const actual = sql("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='"+kind+"'").split(/\r?\n/);
    check([...names].every(t=>actual.includes(t)),"Required relation missing");
  }
  const summary=JSON.parse(sql(fs.readFileSync(path.join(__dirname,"catalog.sql"))));
  check(summary.tables===tables.size && summary.invalid===0 && summary.unvalidated===0 &&
    summary.triggers===2 && summary.live_wallet && summary.lifecycle && summary.immutable &&
    summary.audit && summary.legacy && summary.identity && !summary.can_approve &&
    summary.pending_guard,"Schema or participant approval guard missing. See scripts/demo/README.md");
  console.log("Verified migration hashes 001-012;", indexes.size,"named indexes;",JSON.stringify(summary));
  console.log("Persistent witness:",meta.namespace);
}
async function main() {
  if (action==="snapshot-check") return console.log(reviewedSnapshot());
  if (action==="guard-sql") return console.log(guard);
  if (action==="init") return initialize();
  const meta=JSON.parse(fs.readFileSync(config,"utf8"));
  check(meta.database===database && /^[a-z0-9._-]{8,64}$/.test(meta.namespace),"Demo identity missing");
  if (action==="db-start") {
    if (!verifyContainer(meta)) docker("start",container);
    return validate(meta);
  }
  if (action==="db-stop") {
    check(!fs.existsSync(path.join(home,"running")), "Stop the demo frontend first");
    if (verifyContainer(meta)) docker("stop","-t","60",container);
    console.log("Only demo database stopped. Named volume retained.");
    return;
  }
  await validate(meta);
  if (action==="check") return;
  if (action==="registration-check"){
    check(sql("SELECT (SELECT count(*) FROM participants)+(SELECT count(*) FROM company_registration_challenges)+(SELECT count(*) FROM tester_registration_challenges)")==="0",
      "Registration preflight is one-time, on an empty demo only");
  }
  if (action==="backup") {
    const name="supply-" + new Date().toISOString().replace(/[:.]/g,"-")+"-"+random().slice(0,8)+".dump";
    const dest=path.join(home,"backups",name);
    docker("exec",container,"pg_dump","-U",owner,"-d",database,"-Fc","-f","/tmp/"+name);
    docker("exec",container,"pg_restore","--list","/tmp/"+name);
    docker("cp",container+":/tmp/"+name,dest);
    console.log("Archive inventory readable",dest,"bytes:",fs.statSync(dest).size,"SHA256",checksum(fs.readFileSync(dest)));
    return;
  }
  if (action==="stop-app") {
    const flag=path.join(home,"stop-request");
    check(fs.existsSync(path.join(home,"running")),"Demo app is not marked running");
    fs.writeFileSync(flag,"stop",{flag:"wx"});
    console.log("Stop requested. Wait for the demo app to exit before stopping PostgreSQL.");
    return;
  }
  if (["app","probe","registration-check","approve","operator-check"].includes(action)) {
    const dry=action==="operator-check";
    const operator=action==="approve" || dry;
    // Never accept alternate connection settings, shell commands or arbitrary flags.
    const supplied=process.argv.slice(3);
    if (action==="approve") {
      check(/^0x[0-9a-fA-F]{40}$/.test(supplied[0] ?? "") && supplied.length<=2 &&
        (!supplied[1] || supplied[1]==="--supplier"),"Supply the approved public wallet and optional --supplier");
    }
    if (action==="app") {
      await checkPort(web);
      check(!fs.readdirSync(app).some(n=>n.startsWith(".env")), "Unexpected dotenv file in isolated frontend");
    }
    const username=operator ? owner : "demo_portal";
    const value=fs.readFileSync(file(operator?"cluster":"portal"),"utf8");
    const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
      /^(path|systemroot|comspec|temp|tmp|windir|userprofile|localappdata|appdata|pathext|number_of_processors)$/i.test(name)));
    Object.assign(env,{DATABASE_URL:"postgres://"+username+":"+value+"@127.0.0.1:55432/"+database+"?application_name=sc10d1_"+username,
      PROCUREMENT_DATASET_NAMESPACE:meta.namespace,NEXT_TELEMETRY_DISABLED:"1",NODE_ENV:"development"});
    if (action==="app") env.AUTH_SESSION_SECRET=fs.readFileSync(file("session"),"utf8");
    if(operator) Object.assign(env,{NODE_PATH:path.join(repo,"node_modules"),DOTENV_CONFIG_PATH:file("no-dotenv"),
      TS_NODE_SKIP_PROJECT:"true",
      TS_NODE_COMPILER_OPTIONS:JSON.stringify({module:"Node16",moduleResolution:"Node16",target:"ES2020",esModuleInterop:true})});
    const args=operator ? ["-r",path.join(repo,"node_modules/ts-node/register/transpile-only"),
      path.join(home,"scripts/admin/verifyCompany.ts"),...supplied] : [path.join(__dirname,"portal.cjs"),action];
    if(dry){
      // Use a random, confirmed absent synthetic address to check the
      // pinned approval script's defensive role lookup. No account is approved.
      const address="0x"+random().slice(0,40);
      check(sql("SELECT count(*) FROM participants WHERE lower(wallet_address)='"+address+"'")==="0",
        "Nonparticipant probe failed");
      for(const flag of [[],["--supplier"]]){
        const test=spawnSync(process.execPath,[...args.slice(0,3),address,...flag],{
          cwd:home, encoding:"utf8", timeout:20000, env});
        check(test.status===1 && /Participant was not found/.test(test.stderr),
          "Operator check did not reach the participant guard");
      }
      console.log("Buyer and supplier operator commands reached missing-account denial. No participants changed.");
      return;
    }
    const result=spawnSync(process.execPath,args,{env,cwd:operator?home:app,stdio:"inherit",windowsHide:true});
    process.exitCode=result.status ?? 1;
    return;
  }
  throw new Error("Unknown action");
}
main().catch(error=>{
  const message=error.message.split("\n")[0];
  console.error("Demo action failed:",message.startsWith("Command failed") ? "External command failed; inspect the dedicated resource and retry." : message.replace(/postgres\S+:\/\/\S+/g,"[redacted]"));
  if(error.stderr && !String(error.stderr).includes("PASSWORD")) {
    const safe = String(error.stderr).split(/\r?\n/).filter(v=>/^(ERROR:|FATAL:|docker:|psql:|psql:<stdin>|error during connect)/.test(v)
      && !/password|secret|credential|token|sign(ed|er)|connection.*:\/\//i.test(v));
    if (safe.length) console.error(safe[0].slice(0,170));
  }
  process.exitCode=1;
});
