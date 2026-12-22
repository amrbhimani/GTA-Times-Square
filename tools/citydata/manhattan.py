"""Build the browser island. Run from repo root with shapely 2.2 and pyproj 3.8."""
import gzip, hashlib, json, math, pathlib, urllib.request
import shapely as geo
from shapely.geometry import shape, box, LineString
from shapely.affinity import affine_transform
from pyproj import Proj

root = pathlib.Path('tools/citydata')
frame = json.loads((root/'frame.json').read_text())
origin = frame['origin']
project = Proj(proj='tmerc', lon_0=origin['lon'], lat_0=origin['lat'], ellps='WGS84')
angle = math.radians(frame['gridBearingDeg'])
c, s = math.cos(angle), math.sin(angle)
sources = {
    'land':'gthc-hcne.json',
    'areas':'9nt8-h7nd.json?borocode=1&$limit=200',
    'parks':'y6ja-fw4f.json?$limit=50000&$select=the_geom,park_name&$where=within_box(the_geom,40.89,-74.03,40.69,-73.90)',
    'roads':'inkn-q76z.json?boroughcode=1&$limit=50000&$select=the_geom,physicalid,full_street_name,streetwidth,rw_type,trafdir,status',
    'buildings':'5zhs-2jue.json?$limit=100000&$where=bin%20between%201000000%20and%201999999&$select=the_geom,bin,height_roof',
}
lock = root/'manhattan.lock.json'
hashes = json.loads(lock.read_text()) if lock.exists() else {}

def rows(key):
    file = pathlib.Path(f'citydata/raw/island-{key}.json')
    file.parent.mkdir(exist_ok=True, parents=True)
    if not file.exists():
        file.write_bytes(urllib.request.urlopen('https://data.cityofnewyork.us/resource/'+sources[key]).read())
    data = file.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if hashes.setdefault(key,digest) != digest:
        raise ValueError(f'{file} has changed. Review the NYC release before refreshing the lock.')
    for row in json.loads(data):
        g = geo.transform(shape(row['the_geom']), project, interleaved=False)
        yield row, affine_transform(g,[c,-s,-s,-c,0,0])

def parts(g, kind='Polygon'):
    if g.is_empty: return
    if g.geom_type == kind: yield g
    elif hasattr(g,'geoms'):
        for p in g.geoms: yield from parts(p,kind)

def coords(line):
    return [round(v,1) for xy in line.coords for v in xy]

# The largest connected polygon is Manhattan Island. Reserve the existing detailed
# district and its waterfront, including its piers, for the authored world.
land = max(next(g for r,g in rows('land') if r['borocode']=='1').geoms,key=lambda p:p.area)
land = land.simplify(1.5).buffer(0)
core = box(-1341,-490,330,340)
waterfront = box(-1800,-490,-1341,340)
land = land.union(core).difference(waterfront)
outside = land.difference(core)
geo.prepare(outside)
out = dict(version=1, core=list(core.bounds), bounds=list(land.bounds), coast=coords(land.exterior),
           parks=[], areas=[], roads=[], buildings=[], starts={})
for row,g in rows('areas'):
    for p in parts(g.buffer(0).intersection(land)):
        if p.area < 5000: continue
        name = row['ntaname'].replace('-Governors Island-Ellis Island-Liberty Island','').replace('-Roosevelt Island','')
        out['areas'].append([name,coords(p.simplify(4).exterior)])
for _,g in rows('parks'):
    if not outside.intersects(g): continue
    for p in parts(g.buffer(0).intersection(outside)):
        if p.area>50: out['parks'].append(coords(p.simplify(1).exterior))

# Pick clear stretches near each neighborhood's centre for optional starts.
targets = {'battery':'Financial District','soho':'SoHo','village':'Greenwich Village',
           'chelsea':'Chelsea','east':'East Midtown','park':'Central Park','upper-west':'Upper West Side (Central)',
           'harlem':'Harlem (North)','heights':'Washington Heights (North)','inwood':'Inwood'}
centres = {k:geo.Polygon(list(zip(a[::2],a[1::2]))).centroid for k,v in targets.items()
           for name,a in out['areas'] if name.startswith(v)}
scores = {}
for row,g in rows('roads'):
    t = int(row['rw_type'])
    if t in (4,14) or row['status']!='2' or not outside.intersects(g): continue
    path = t in (6,7) or 'PATH' in row.get('full_street_name','')
    width = 3 if path else round(max(6,min(26,(float(row.get('streetwidth') or 0) or 36)*1200/3937)),1)
    for line in parts(g.intersection(outside),'LineString'):
        if line.length<1: continue
        line = line.simplify(.45)
        out['roads'].append([row.get('full_street_name',''),width,coords(line),row.get('trafdir') if t in (1,2) and not path else None])
        if path or t!=1 or width<10: continue
        for (x,z),(u,v) in zip(line.coords,list(line.coords)[1:]):
            if math.hypot(u-x,v-z)<48: continue
            a,b = (x+u)/2,(z+v)/2
            for k,p in centres.items():
                d = (a-p.x)**2+(b-p.y)**2
                if d<scores.get(k,math.inf):
                    scores[k]=d
                    out['starts'][k]=[round(a,1),round(b,1),round(math.atan2(u-x,v-z),5)]
# The authored highway is east of surveyed Twelfth Avenue. Connect its south
# exit to W 40th and cut a corridor through the overlapping convention centre.
highway = -1305
crossing = next(LineString(list(zip(p[::2],p[1::2]))) for name,w,p,_ in out['roads']
                if name=='W  40 ST' and min(p[::2])<highway<max(p[::2]) and w>6)
join = crossing.intersection(LineString([(highway,core.bounds[3]),(highway,land.bounds[3])]))
connector = LineString([(highway,core.bounds[3]),join.coords[0]])
out['roads'].append(['WEST SIDE HWY',22,coords(connector),None])
corridor = connector.buffer(14)
for row,g in rows('buildings'):
    if not outside.intersects(g): continue
    if corridor.intersects(g): g = g.buffer(0).difference(corridor)
    h = float(row.get('height_roof') or 0)*1200/3937
    for p in parts(g.buffer(0).intersection(outside)):
        if p.area<12: continue
        # A single outer shell per footprint. Missing heights use a three-storey kit.
        out['buildings'].append([round(max(3,h if h>0 else 10),1),coords(p.simplify(.8).exterior)])
assert len(out['starts'])==len(targets) and len(out['buildings'])>35000 and len(out['roads'])>9000
print(out['bounds'],out['starts'],{k:len(v) for k,v in out.items() if isinstance(v,list)})
lock.write_text(json.dumps(hashes,indent=2)+'\n')
pathlib.Path('public/assets/world/manhattan.bin').write_bytes(gzip.compress(json.dumps(out,separators=(',',':')).encode(),mtime=0))
