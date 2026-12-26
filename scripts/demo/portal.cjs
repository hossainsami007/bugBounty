// Standalone loopback demonstration launcher, not application or worker code.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const http=require("node:http");
const {createRequire}=require("node:module");
const fromApp=createRequire(path.resolve("package.json"));
const {Client}=fromApp("pg");
const config=JSON.parse(fs.readFileSync("../private/identity.json"));
const base="http://127.0.0.1:3100";
async function checkDatabase() {
  const url=new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.port,"55432");
  assert.equal(url.pathname,"/thesis_supply_demo10d1");
  assert.equal(url.username,"demo_portal");
  assert.equal(process.env.PROCUREMENT_DATASET_NAMESPACE,config.namespace);
  const db=new Client({connectionString:url.href,connectionTimeoutMillis:5000});
  try {
    await db.connect();
    const {rows:[row]}=await db.query("SELECT current_database() AS db,current_user AS actor, current_setting('application_name') AS app, current_setting('server_version') AS version");
    assert.equal(row.actor,"demo_portal");
    assert.equal(row.db,config.database);
    console.log("Portal connection confirmed",row.db,row.actor,row.version,config.namespace);
    if (process.argv[2]==="probe") {
      const checks=await db.query("SELECT count(*)::int AS sessions, bool_and(datname=current_database()) AS isolated FROM pg_stat_activity WHERE application_name='sc10d1_demo_portal' AND pid<>pg_backend_pid()");
      assert.ok(checks.rows[0].isolated && checks.rows[0].sessions>0);
      console.log("Demo application pool sessions",checks.rows[0].sessions);
    }
  } finally {await db.end();}
}
async function probe() {
  const get=async route=>fetch(base+route,{redirect:"manual",signal:AbortSignal.timeout(90000)});
  const home=await get("/");
  const html=await home.text();
  assert.equal(home.status,200);
  assert.ok(html.includes("Buyer") && html.includes("Supplier") && html.includes("Sign in with MetaMask"));
  console.log("GET / 200: buyer and supplier access controls present");
  for(const role of ["buyer","supplier"]){
    const res=await get("/supply-chain/"+role+"/dashboard");
    const body=await res.text();
    const location=res.headers.get("location") ?? body.match(/http-equiv="refresh" content="[^"]*?url=([^"]+)"/i)?.[1];
    assert.ok(location && new URL(location,base).searchParams.get("access")==="required");
    const api=await get("/api/supply-chain/"+role+"/orders");
    assert.equal(api.status,401);
    console.log(role,"guest dashboard redirected to sign-in; protected orders 401");
  }
  // Synthetic unregistered addresses: no login session or registration issued.
  for (const prefix of ["auth","tester/auth"]){
    const res=await fetch(base+"/api/"+prefix+"/challenge",{method:"POST",redirect:"manual",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({walletAddress:"0x"+require("node:crypto").randomBytes(20).toString("hex")})});
    assert.equal(res.status,404);
    assert.match((await res.json()).code,/_NOT_REGISTERED$/);
    console.log(prefix,"unregistered synthetic wallet correctly denied (404)");
  }
  await checkDatabase();
}
async function registration() {
  await checkDatabase();
  for(const role of ["company","tester"]) {
    const walletAddress="0x"+require("node:crypto").randomBytes(20).toString("hex");
    const body=role==="company" ? {walletAddress,companyName:"Synthetic readiness buyer",contactPersonName:"Preflight contact",email:"buyer-preflight@example.test"} :
      {walletAddress,username:"SyntheticPreflight",email:"supplier-preflight@example.test"};
    const res=await fetch(base+"/api/"+role+"/register/challenge",{method:"POST",redirect:"manual",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    assert.equal(res.status,201);
    const result=await res.json();
    assert.ok(result.success && (result.challenge?.id ?? result.challengeId));
    console.log(role,"synthetic registration challenge issued, unsigned (201)");
  }
}
async function run() {
  if(process.argv[2]==="probe")return probe();
  if(process.argv[2]==="registration-check")return registration();
  await checkDatabase();
  const running=path.resolve("../running"), stop=path.resolve("../stop-request");
  if(fs.existsSync(running)||fs.existsSync(stop)) throw new Error("Existing demo process marker");
  const next=fromApp("next");
  const app=next({dev:true,webpack:true,hostname:"127.0.0.1",port:3100,dir:process.cwd()});
  await app.prepare();
  const server=http.createServer(app.getRequestHandler());
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(3100,"127.0.0.1",resolve);
  });
  fs.writeFileSync(running,String(process.pid),{flag:"wx"});
  console.log("Isolated application ready",base);
  async function shutdown(){
    clearInterval(timer);
    server.close();
    await app.close();
    await globalThis.postgresPool?.end();
    if(fs.existsSync(stop))fs.unlinkSync(stop);
    fs.unlinkSync(running);
    console.log("Isolated frontend stopped");
    process.exit(0);
  }
  const timer=setInterval(()=>{if(fs.existsSync(stop))void shutdown();},500);
  process.once("SIGINT",shutdown);
}
run().catch(error=>{console.error("Demo portal",process.argv[2],"failed",error.code || "preflight check");process.exit(1)});
