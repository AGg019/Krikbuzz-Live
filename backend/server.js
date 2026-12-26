import express from "express";
import http from "http";
import cors from "cors";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "node:crypto";

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, "data.json");
const PORT = process.env.PORT || 4000;
const SECRET = process.env.JWT_SECRET || "dev-only-change-this-secret";
const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "1mb" }));

const initial = {
  users: [], balls: [], predictions: [], chat: [],
  match: { id: "demo", teamA: "India", teamB: "Australia", status: "LIVE", innings: 1, seq: 0 }
};
function load() {
  try { return { ...initial, ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) }; }
  catch { return structuredClone(initial); }
}
let db = load();
function save() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  } catch (error) {
    console.error("Database save error:", error);
  }
}
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

function tokenFor(user) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role, name: user.name }, SECRET, { expiresIn: "7d" });
}
function auth(req, res, next) {
  const raw = req.headers.authorization || "";
  try {
    if (!raw.startsWith("Bearer ")) throw new Error("Missing token");
    req.user = jwt.verify(raw.slice(7), SECRET);
    next();
  } catch { res.status(401).json({ error: "Authentication required" }); }
}
function admin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin access only" });
  next();
}
function score() {
  const balls = db.balls.filter(b => b.innings === db.match.innings);
  const runs = balls.reduce((s,b)=>s+b.runs,0);
  const wickets = balls.reduce((s,b)=>s+(b.wicket?1:0),0);
  const legal = balls.filter(b=>!b.extraType || b.extraType==="").length;
  const overs = `${Math.floor(legal/6)}.${legal%6}`;
  return { runs, wickets, overs, runRate: legal ? Number((runs/(legal/6)).toFixed(2)) : 0, legalBalls: legal };
}
function ballCommentary(ball) {
  const extras = ball.extraType ? ` ${ball.extraType}` : "";
  if (ball.wicket) return `OUT! ${ball.batter} is dismissed. ${ball.runs} run${ball.runs===1?"":"s"} from the delivery.`;
  if (ball.runs===6) return `SIX! ${ball.batter} launches it over the boundary.`;
  if (ball.runs===4) return `FOUR! ${ball.batter} finds the boundary with a crisp shot.`;
  if (ball.runs===0) return `Dot ball. ${ball.bowler} keeps the pressure on.`;
  return `${ball.batter} collects ${ball.runs} run${ball.runs===1?"":"s"}${extras}.`;
}
async function aiCommentary(ball) {
  const fallback = ballCommentary(ball);
  if (!process.env.GEMINI_API_KEY) return fallback;
  try {
    const prompt = `Write one short cricket commentary line using ONLY these facts. Do not add facts: ${JSON.stringify({runs:ball.runs,wicket:ball.wicket,extraType:ball.extraType,batter:ball.batter,bowler:ball.bowler,over:ball.over,ball:ball.ball})}`;
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL || "gemini-2.0-flash"}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({contents:[{parts:[{text:prompt}]}]})
    });
    const j = await r.json();
    return j.candidates?.[0]?.content?.parts?.[0]?.text?.trim()?.slice(0,240) || fallback;
  } catch { return fallback; }
}
function emitBall(ball) {
  const payload = { type:"ball", ...ball };
  io.to(`match:${ball.matchId}`).emit("message", payload);
}
function nextBall() {
  const innings = db.match.innings;
  const inningsBalls = db.balls.filter(b=>b.innings===innings);
  const legal = inningsBalls.filter(b=>!b.extraType).length;
  const over = Math.floor(legal/6);
  const ballNo = legal%6 + 1;
  const outcomes = [0,1,1,2,2,3,4,0,1,0,6];
  const runs = outcomes[Math.floor(Math.random()*outcomes.length)];
  const wicket = Math.random() < 0.035;
  const extra = Math.random() < 0.045 ? (Math.random()<0.5?"wide":"no-ball") : "";
  const obj = {
    matchId:"demo", seq:++db.match.seq, innings, over, ball:ballNo,
    batter: ["A. Sharma","V. Kohli","S. Iyer","K. Rahul"][Math.floor(Math.random()*4)],
    bowler: ["P. Cummins","M. Starc","A. Zampa"][Math.floor(Math.random()*3)],
    runs: extra ? 1 : runs, wicket, extraType:extra,
    createdAt:new Date().toISOString()
  };
  db.balls.push(obj); save();
  // Fan-out immediately; commentary is enriched asynchronously and never delays the ball.
  emitBall(obj);
  aiCommentary(obj).then(commentary=>{
    const stored = db.balls.find(b=>b.seq===obj.seq);
    if (stored) { stored.commentary = commentary; save(); io.to(`match:demo`).emit("message",{type:"commentary",seq:obj.seq,commentary}); }
  });
  scorePredictionsIfOverComplete(innings, over);
}
function scorePredictionsIfOverComplete(innings, over) {
  const legalInOver = db.balls.filter(b=>b.innings===innings && b.over===over && !b.extraType).length;
  if (legalInOver < 6) return;
  const total = db.balls.filter(b=>b.innings===innings && b.over===over).reduce((s,b)=>s+b.runs,0);
  const actual = total<=5?"0-5":total<=10?"6-10":"11+";
  for (const p of db.predictions.filter(p=>p.innings===innings && p.over===over && p.points==null)) {
    const buckets=["0-5","6-10","11+"], a=buckets.indexOf(actual), g=buckets.indexOf(p.bucket);
    p.points = a===g ? 10 : Math.abs(a-g)===1 ? 3 : 0;
  }
  save();
}
if (!db.users.some(u=>u.role==="admin")) {
  const email=(process.env.ADMIN_EMAIL||"admin@krikbuzz.com").toLowerCase();
  const password=process.env.ADMIN_PASSWORD||"Admin@123";
  db.users.push({id:"admin-1",name:"Krikbuzz Admin",email,passwordHash:bcrypt.hashSync(password,10),role:"admin",createdAt:new Date().toISOString()});
  save();
}

app.get("/api/health", (_req,res)=>res.json({status:"ok"}));
app.post("/api/auth/signup", async (req,res)=>{
  const {email,password,name}=req.body||{};
  if (!email || !password || !name || password.length<6) return res.status(400).json({error:"Name, valid email and password (6+ characters) are required"});
  const normalized=email.toLowerCase().trim();
  if (db.users.some(u=>u.email===normalized)) return res.status(409).json({error:"Email already registered"});
  const user={id:randomUUID(),name:String(name).trim(),email:normalized,passwordHash:await bcrypt.hash(password,10),role:"fan",createdAt:new Date().toISOString()};
  db.users.push(user); save();
  res.status(201).json({token:tokenFor(user),user:{id:user.id,name:user.name,email:user.email,role:user.role}});
});
app.post("/api/auth/login", async (req,res)=>{
  const {email,password}=req.body||{};
  const user=db.users.find(u=>u.email===String(email||"").toLowerCase().trim());
  if (!user || !await bcrypt.compare(password||"",user.passwordHash)) return res.status(401).json({error:"Invalid email or password"});
  res.json({token:tokenFor(user),user:{id:user.id,name:user.name,email:user.email,role:user.role}});
});
app.get("/api/matches", (_req,res)=>res.json([{...db.match,...score(),teamA:"India",teamB:"Australia"}]));
app.get("/api/matches/:id/balls", (req,res)=>{
  if(req.params.id!=="demo") return res.status(404).json({error:"Match not found"});
  const since=Math.max(0,Number(req.query.since)||0);
  res.json({balls:db.balls.filter(b=>b.matchId==="demo"&&b.seq>since).sort((a,b)=>a.seq-b.seq)});
});
app.post("/api/matches/:id/predictions", auth, (req,res)=>{
  const {innings,over,bucket}=req.body||{};
  if(req.params.id!=="demo" || ![ "0-5","6-10","11+" ].includes(bucket)) return res.status(400).json({error:"Invalid match or bucket"});
  const currentLegal=db.balls.filter(b=>b.innings===Number(innings)&&!b.extraType).length;
  const currentOver=Math.floor(currentLegal/6);
  if(Number(over)!==currentOver || currentLegal%6!==0) return res.status(409).json({error:"Predictions lock when an over starts"});
  if(db.predictions.some(p=>p.userId===req.user.id&&p.innings===Number(innings)&&p.over===Number(over))) return res.status(409).json({error:"You already predicted this over"});
  const p={id:randomUUID(),userId:req.user.id,name:req.user.name,innings:Number(innings),over:Number(over),bucket,points:null,createdAt:new Date().toISOString()};
  db.predictions.push(p); save(); res.status(201).json({prediction:p});
});
app.get("/api/matches/:id/leaderboard", (_req,res)=>{
  const totals={}; for(const p of db.predictions){totals[p.userId]??={userId:p.userId,name:p.name,points:0,predictions:0};totals[p.userId].points+=p.points||0;totals[p.userId].predictions++;}
  res.json({leaderboard:Object.values(totals).sort((a,b)=>b.points-a.points)});
});
const rate=new Map();
const blocked=/(fuck|shit|bitch|asshole|idiot|stupid)/i;
app.get("/api/matches/:id/chat-history", auth, (req,res)=>{
  res.json({messages:db.chat.filter(m=>m.matchId===req.params.id).slice(-80)});
});
app.post("/api/matches/:id/chat", auth, (req,res)=>{
  const text=String(req.body?.text||"").trim();
  if(!text || text.length>500) return res.status(400).json({error:"Message must be 1-500 characters"});
  if(blocked.test(text)) return res.status(422).json({error:"Message blocked by chat moderation"});
  const now=Date.now(), recent=(rate.get(req.user.id)||[]).filter(t=>now-t<10000);
  if(recent.length>=5) return res.status(429).json({error:"Rate limit: maximum 5 messages per 10 seconds"});
  recent.push(now); rate.set(req.user.id,recent);
  const msg={id:randomUUID(),matchId:req.params.id,userId:req.user.id,name:req.user.name,text,createdAt:new Date().toISOString()};
  db.chat.push(msg); save(); io.to(`match:${req.params.id}`).emit("message",{type:"chat",...msg}); res.status(201).json({message:msg});
});
app.post("/api/matches/:id/ask", async (req,res)=>{
  const q=String(req.body?.question||"").toLowerCase();
  const balls=db.balls.filter(b=>b.innings===db.match.innings);
  const runs=balls.reduce((s,b)=>s+b.runs,0), wickets=balls.filter(b=>b.wicket).length;
  const byBatter={}; balls.forEach(b=>byBatter[b.batter]=(byBatter[b.batter]||0)+b.runs);
  const top=Object.entries(byBatter).sort((a,b)=>b[1]-a[1])[0];
  let answer;
  if(/top scorer|most runs|highest scorer/.test(q)) answer=top?`${top[0]} is the top scorer in the stored demo data with ${top[1]} runs.`:"The stored match data does not contain a scorer yet.";
  else if(/total runs|score|how many runs/.test(q)) answer=`The current stored innings score is ${runs}/${wickets}.`;
  else if(/wicket/.test(q)) answer=`The current stored innings has ${wickets} wicket${wickets===1?"":"s"}.`;
  else if(/over|run rate/.test(q)){const s=score();answer=`The current score is ${s.runs}/${s.wickets} in ${s.overs} overs, run rate ${s.runRate}.`;}
  else answer="I can't answer that from the stored match data yet. Try asking for the current score, wickets, overs, run rate or top scorer.";
  res.json({answer});
});
app.post("/api/matches/:id/simulate", auth, admin, (_req,res)=>{nextBall();res.json({status:"ball_generated"});});

io.on("connection",(socket)=>{
  const matchId=socket.handshake.query.matchId||"demo";
  const since=Math.max(0,Number(socket.handshake.query.since)||0);
  const room=`match:${matchId}`;
  socket.join(room);
  socket.emit("connected",{matchId,since});
  socket.on("ready",()=>{
    const missed=db.balls.filter(b=>b.matchId===matchId&&b.seq>since).sort((a,b)=>a.seq-b.seq);
    // Replay in sequence. The client deduplicates any live event that overlaps this snapshot.
    for(const b of missed) socket.emit("message",{type:"ball",...b});
    socket.emit("replay_complete",{lastSeq:missed.at(-1)?.seq||since});
  });
});

setInterval(nextBall, 2000);
server.listen(PORT,()=>console.log(`Krikbuzz API running at http://localhost:${PORT}`));
