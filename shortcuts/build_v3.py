# Builds Chop Health v3 from the user's own working copy (current.plist):
#  - Extras use the key Chop Health already read (drops the duplicate key-file steps that broke on paste)
#  - Each Health read is gated by Chop's "read" answer, so a type with no data is never searched (no more stops)
#  - Dietary Energy -> "Dietary Calories" (the name Shortcuts uses; the Log step already uses it)
import plistlib, uuid, copy
U=lambda: str(uuid.uuid4()).upper()
d=plistlib.load(open("current.plist","rb"))
A=d["WFWorkflowActions"]
uid=lambda a: a["WFWorkflowActionParameters"].get("UUID")
ident=lambda a: a["WFWorkflowActionIdentifier"].replace("is.workflow.actions.","")
byuuid={uid(a)[:8]:a for a in A if uid(a)}
def idx(prefix): return next(i for i,a in enumerate(A) if (uid(a) or "").startswith(prefix))

MAINKEY="42F79827-5119-4686-A4C4-900501489435"   # Replace Text at the top: the key
DICT="AC79BA1A-21A0-4F21-8C22-35617B467E13"      # Get Dictionary from the steps POST answer
DUPKEY="93802587"                                  # pasted Replace Text (to be removed)
assert uid(A[4])==MAINKEY and uid(A[14])==DICT

# 1) point every reference of the duplicate key to the main key
def walk(o):
    if isinstance(o,dict):
        if o.get("OutputUUID","").startswith(DUPKEY): o["OutputUUID"]=MAINKEY
        for v in o.values(): walk(v)
    elif isinstance(o,list):
        for v in o: walk(v)
walk(A)
# drop the three pasted key steps (Get File, Get Text, Replace Text) right after the ack POST
i38=idx("2AFE3A4A"); assert [ident(a) for a in A[i38:i38+3]]==["documentpicker.open","detect.text","text.replace"]
del A[i38:i38+3]

# 2) Dietary Energy -> Dietary Calories in the Find step
for a in A:
    if ident(a)=="filter.health.quantity":
        e=a["WFWorkflowActionParameters"]["WFContentItemFilter"]["Value"]["WFActionParameterFilterTemplates"][0]["Values"]["Enumeration"]
        if e["Value"]=="Dietary Energy": e["Value"]="Dietary Calories"

def act(i,**p): return {"WFWorkflowActionIdentifier":"is.workflow.actions."+i,"WFWorkflowActionParameters":p}
out=lambda u,n:{"Value":{"OutputUUID":u,"Type":"ActionOutput","OutputName":n},"WFSerializationType":"WFTextTokenAttachment"}
def getv(key,src,srcname,u): return act("getvalueforkey",UUID=u,WFInput=out(src,srcname),WFDictionaryKey=key)
def gate(srcu,body):
    g=U(); return [act("repeat.each",WFControlFlowMode=0,GroupingIdentifier=g,WFInput=out(srcu,"Dictionary Value"))]+body+[act("repeat.each",UUID=U(),WFControlFlowMode=2,GroupingIdentifier=g)]
nothing=lambda: act("nothing")

# 3) read the gates from Chop's answer, right after the ack POST
RD,GW,GF,GC=U(),U(),U(),U()
ack=idx("BB931156")
A[ack+1:ack+1]=[getv("read",DICT,"Dictionary",RD), getv("weight",RD,"Dictionary Value",GW), getv("food",RD,"Dictionary Value",GF), getv("cycle",RD,"Dictionary Value",GC)]

# 4) wrap each Find in its gate; food: move the four Finds into one gate before their loops
def take(prefix):
    i=idx(prefix); a=A.pop(i); return i,a
iw,fw=take("B94362F6");            A[iw:iw]=gate(GW,[nothing(),fw])
finds=[]
for p in ("02EFE8F6","C8120585","4683F2B8","E38319D1"):
    i,a=take(p); finds.append((i,a))
first=finds[0][0]
body=[]
for _,a in finds: body+= [nothing(),a]
A[first:first]=gate(GF,body)
ic,fc=take("DF44DC83");            A[ic:ic]=gate(GC,[nothing(),fc])

# 5) the extras POSTs report the shortcut version, so the app can offer updates
for a in A:
    p=a["WFWorkflowActionParameters"]
    if a["WFWorkflowActionIdentifier"].endswith("downloadurl") and "WFRequestVariable" in p:
        v=p["WFURL"]["Value"]
        if v["string"].endswith("chop-health?key=\ufffc"): v["string"]+="&v=3"
d["WFWorkflowActions"]=A
plistlib.dump(d,open("Chop Health v3.shortcut","wb"),fmt=plistlib.FMT_BINARY)
print(len(A),"actions")
for i,a in enumerate(A):
    p=a["WFWorkflowActionParameters"]; x=ident(a); e=""
    if x=="filter.health.quantity": e=p["WFContentItemFilter"]["Value"]["WFActionParameterFilterTemplates"][0]["Values"]["Enumeration"]["Value"]
    if x=="getvalueforkey": e=p["WFDictionaryKey"]
    if x=="repeat.each": e="start" if p["WFControlFlowMode"]==0 else "end"
    if i>=36: print(i,x,e)
