"""Calc Trade Companion: read-only monitoring of an authorized JSON listing feed."""
import tkinter as tk
from tkinter import ttk, filedialog, messagebox
import json, math, os, re, time, threading, queue, webbrowser, urllib.request, urllib.parse, unicodedata
from datetime import datetime
from collections import Counter, OrderedDict
from pathlib import Path

SITES={"elve":"https://elvebredd.com/trade-center","amvgg":"https://amvgg.com/trades"}
POST={"elve":"https://elvebredd.com/create-listing?return=trade","amvgg":"https://amvgg.com/trades/create"}
SETTINGS=Path(os.environ.get("LOCALAPPDATA",str(Path.home())))/"CalcTradeCompanion"/"settings.json"
MAX_FEED_BYTES=8*1024*1024


def review_url(listing):
    source=listing["source"]
    ident=listing["id"]
    if source=="elve" and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}",ident):
        return SITES[source]+"?"+urllib.parse.urlencode({"listing":ident})
    return SITES[source]


def timestamp(x):
    try:
        t=datetime.fromisoformat(str(x).replace("Z","+00:00"))
        return t.timestamp() if t.tzinfo else float("nan")
    except (ValueError, TypeError, OverflowError): return float("nan")

def key(p):
    n=p.get("name",p.get("n"));g=p.get("type","reg")
    f=p.get("fly",p.get("f_st",False));r=p.get("ride",p.get("r_st",False))
    if not isinstance(n,str) or not n.strip() or g not in ("reg","neon","mega") or type(f) is not bool or type(r) is not bool: raise ValueError("Invalid pet")
    return (" ".join(unicodedata.normalize("NFKC",n).casefold().split()),g,f,r)

def owned(data):
    locked={str(x).casefold() for x in data.get("lockedPets",[])}
    out=Counter();ids=set()
    for p in data.get("inventory",data.get("inv",[])):
        k=key(p);i=p.get("id",p.get("uid"))
        if i is None or str(i) in ids: raise ValueError("Invalid inventory IDs")
        ids.add(str(i))
        if not (p.get("locked") or p.get("reserved") or k[0] in locked):out[k]+=1
    return out

def scan(payload,inv,profit=10,loss=.5,floor=4,now=None):
    now=time.time() if now is None else now
    if not (5<=profit<=10000 and 0<=loss<=1 and 0<=floor<=10):raise ValueError("Invalid settings")
    rows=payload.get("listings")
    if not isinstance(rows,list) or len(rows)>5000:raise ValueError("Invalid listing feed")
    def metrics(items):
        if not 1<=len(items)<=18:raise ValueError("Invalid bundle")
        out=[]
        for p in items:
            key(p);v=p.get("value");d=p.get("demand");u=p.get("unit")
            if type(v) not in (int,float) or type(d) not in (int,float) or not math.isfinite(v) or not math.isfinite(d) or v<=0 or not 0<=d<=10 or not isinstance(u,str) or not u or not 0<=now-timestamp(p.get("valuedAt"))<=604800:raise ValueError("Unverified metrics")
            out.append((v,d,u))
        return out
    result=[];seen=set()
    for t in rows:
        try:
            source=t["source"];ident=t["id"]
            if source not in SITES or not isinstance(ident,str) or not ident or (source,ident) in seen or t.get("status")!="active" or not 0<=now-timestamp(t.get("verifiedAt"))<=300:continue
            if t.get("expiresAt") is not None and not timestamp(t["expiresAt"])>now:continue
            give=t["requesting"];receive=t["offering"]
            if Counter(map(key,give))-inv:continue
            a,b=metrics(give),metrics(receive)
            if len({x[2] for x in a+b})!=1:continue
            av=sum(x[0] for x in a);bv=sum(x[0] for x in b);win=100*(bv-av)/av
            da=sum(x[0]*x[1] for x in a)/av;db=sum(x[0]*x[1] for x in b)/bv
            if win+1e-9<profit or da-db>loss+1e-9 or any(x[1]<floor for x in b):continue
            seen.add((source,ident));result.append((t,win,da-db))
        except (ValueError,TypeError,KeyError,AttributeError,ZeroDivisionError):continue
    return sorted(result,key=lambda x:-x[1])

def fetch(url):
    path=Path(url).expanduser()
    if path.is_absolute():
        with path.open("rb") as file:
            raw=file.read(MAX_FEED_BYTES+1)
        if len(raw)>MAX_FEED_BYTES:raise ValueError("Export is too large")
        return json.loads(raw.decode("utf-8-sig"))
    u=urllib.parse.urlsplit(url)
    if u.scheme!="https" or not u.hostname or u.username or u.password:raise ValueError("Authorized HTTPS feed required")
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*a,**kw):return None
    req=urllib.request.Request(url,headers={"User-Agent":"CalcCompanion/1.0","Accept":"application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as r:
        if r.headers.get_content_type()!="application/json":raise ValueError("Expected JSON feed, not a webpage")
        raw=r.read(MAX_FEED_BYTES+1)
    if len(raw)>MAX_FEED_BYTES:raise ValueError("Feed too large")
    return json.loads(raw)

def main():
    root=tk.Tk();root.title("Calc Trade Companion");root.geometry("850x580")
    frame=ttk.Frame(root,padding=16);frame.pack(fill="both",expand=True)
    ttk.Label(frame,text="Trade Companion",font=("Segoe UI",20,"bold")).pack(anchor="w")
    ttk.Label(frame,text="Read-only monitoring. Review offers on the provider website.").pack(anchor="w")
    status=tk.StringVar(value="Import an inventory exported from Calc. No live feed is configured.")
    try:
        config=json.loads(SETTINGS.read_text(encoding="utf-8"))
        if not isinstance(config,dict):config={}
    except (ValueError,OSError):config={}
    url=tk.StringVar(value=config.get("feed",""))
    profit=tk.StringVar(value=config.get("profit","10"))
    loss=tk.StringVar(value=config.get("loss","0.5"))
    floor=tk.StringVar(value=config.get("floor","4"))
    inventory_path=config.get("inventory","")
    inv=Counter();results=[];seen=OrderedDict();q=queue.Queue();running=False;generation=0;busy=False;timer=None

    def save_config(resume):
        SETTINGS.parent.mkdir(parents=True,exist_ok=True)
        temp=SETTINGS.with_suffix(".tmp")
        temp.write_text(json.dumps({
            "inventory":inventory_path,"feed":url.get().strip(),"profit":profit.get(),
            "loss":loss.get(),"floor":floor.get(),"resume":resume
        }),encoding="utf-8")
        temp.replace(SETTINGS)

    def load():
        nonlocal inv,generation,inventory_path
        path=filedialog.askopenfilename(filetypes=[("Inventory JSON","*.json")])
        if not path:return
        try:
            data=json.loads(Path(path).read_text(encoding="utf-8-sig"))
            inv=owned(data)
            inventory_path=path
            prefs=data.get("settings") or {}
            for field,value in [(profit,prefs.get("minProfit")),(loss,prefs.get("maxDemandLoss")),(floor,prefs.get("minReceiveDemand"))]:
                if type(value) in (int,float):field.set(str(value))
            generation+=1;clear();save_config(running)
            status.set(f"{sum(inv.values())} eligible pets")
        except Exception as e:messagebox.showerror("Import failed",str(e))
    ttk.Button(frame,text="Import Calc inventory",command=load).pack(anchor="w",pady=8)
    ttk.Label(frame,text="Authorized listings feed URL or local JSON export").pack(anchor="w")
    feed_row=ttk.Frame(frame);feed_row.pack(fill="x")
    ttk.Entry(feed_row,textvariable=url).pack(side="left",fill="x",expand=True)
    def browse_feed():
        path=filedialog.askopenfilename(filetypes=[("Listings JSON","*.json")])
        if path:url.set(path)
    ttk.Button(feed_row,text="Browse",command=browse_feed).pack(side="right")
    opts=ttk.Frame(frame);opts.pack(fill="x",pady=8)
    for label,var in [("Min profit %",profit),("Max demand loss",loss),("Min demand",floor)]:
        ttk.Label(opts,text=label).pack(side="left");ttk.Entry(opts,width=7,textvariable=var).pack(side="left",padx=6)
    buttons=ttk.Frame(frame);buttons.pack(fill="x")
    tree=ttk.Treeview(frame,columns=("source","profit","loss","give","receive"),show="headings")
    for c,title,w in [("source","Site",70),("profit","Profit",80),("loss","Demand loss",100),("give","You give",240),("receive","You receive",240)]:
        tree.heading(c,text=title);tree.column(c,width=w)
    tree.pack(fill="both",expand=True,pady=8)
    def clear():
        results.clear();tree.delete(*tree.get_children())
    def label(p):
        n,g,f,r=key(p);return str(p.get("name",p.get("n")))+(" N" if g=="neon" else " M" if g=="mega" else "")+(" F" if f else "")+(" R" if r else "")
    def display(matches):
        clear();results.extend(matches);fresh=False
        for i,(t,w,d) in enumerate(matches[:100]):
            tree.insert("","end",iid=str(i),values=(t["source"],f"{w:+.1f}%",f"{d:+.2f}",", ".join(map(label,t["requesting"])),", ".join(map(label,t["offering"]))))
            k=(t["source"],t["id"]);fresh|=k not in seen
            seen[k]=None
            seen.move_to_end(k)
            if len(seen)>5000:seen.popitem(last=False)
        if fresh:root.bell()
        status.set(f"{len(matches)} qualifying offers. Showing up to 100. Checked at {datetime.now():%H:%M:%S}.")
    def refresh():
        nonlocal busy
        if busy:return
        try:
            params=(float(profit.get()),float(loss.get()),float(floor.get()));scan({"listings":[]},inv,*params)
            if not inventory_path:raise ValueError("Import inventory first")
            feed=url.get().strip()
            if not feed:raise ValueError("Add an authorized HTTPS feed or local listing export.")
            path=inventory_path;g=generation;busy=True
            def worker():
                try:
                    with open(path,encoding="utf-8-sig") as file:
                        snapshot=owned(json.load(file))
                    q.put((g,scan(fetch(feed),snapshot,*params),None))
                except Exception as e:q.put((g,None,str(e)))
            threading.Thread(target=worker,daemon=True).start();status.set("Checking feed...")
        except Exception as e:status.set(str(e))
    def poll():
        nonlocal timer
        if running:refresh();timer=root.after(300000,poll)
    def start():
        nonlocal running
        if running:return
        if not inventory_path or not url.get().strip():
            status.set("Import inventory and choose a listings feed or export.")
            return
        try:
            save_config(True)
        except OSError as error:
            status.set(str(error));return
        running=True;poll()
    def stop():
        nonlocal running,generation,timer
        running=False;generation+=1
        save_config(False)
        if timer is not None:root.after_cancel(timer);timer=None
    def check():
        nonlocal busy
        try:
            while True:
                g,m,e=q.get_nowait();busy=False
                if g!=generation:continue
                if e:clear();status.set("Feed unavailable. "+e+(" Retrying in five minutes." if running else ""))
                else:display(m)
        except queue.Empty:pass
        if any(not 0<=time.time()-timestamp(t["verifiedAt"])<=300 or (t.get("expiresAt") is not None and timestamp(t["expiresAt"])<=time.time()) for t,_,_ in results):
            display([x for x in results if 0<=time.time()-timestamp(x[0]["verifiedAt"])<=300 and (x[0].get("expiresAt") is None or timestamp(x[0]["expiresAt"])>time.time())])
        root.after(1000,check)
    def review():
        sel=tree.selection()
        if not sel:return
        t,_,_=results[int(sel[0])]
        if not 0<=time.time()-timestamp(t["verifiedAt"])<=300 or (t.get("expiresAt") is not None and timestamp(t["expiresAt"])<=time.time()):clear();return
        webbrowser.open(review_url(t))
    for title,cmd in [("Check now",refresh),("Start monitoring",start),("Stop",stop),("Minimize",root.iconify),("Review on website",review)]:ttk.Button(buttons,text=title,command=cmd).pack(side="left",padx=3)
    post_row=ttk.Frame(frame);post_row.pack(fill="x")
    ttk.Button(post_row,text="Post on Elvebredd",command=lambda:webbrowser.open(POST["elve"])).pack(side="left",padx=3)
    ttk.Button(post_row,text="Post on AMVGG",command=lambda:webbrowser.open(POST["amvgg"])).pack(side="left",padx=3)
    ttk.Label(frame,textvariable=status,wraplength=790).pack(anchor="w")
    if config.get("resume") and inventory_path and url.get().strip():
        root.after(500,start)
    check();root.mainloop()

if __name__=="__main__":main()
