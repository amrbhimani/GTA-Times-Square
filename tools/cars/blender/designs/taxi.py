"""The taxi: a full-size, body-on-frame, rear-drive four-door sedan of the kind New York ran as its yellow cab through the 2000s.

Shape source: the side, front and rear orthographic views of the reference blueprint listed in tools/cars/refs/sources.json
("blueprint"). Every *_PX table below is read off its upper side view (the car faces -x of the image, so we see its left side)
in image pixels; zmap / ymap turn them into metres in the game frame (+Z forward, +X the car's left, Y up, origin on the ground
at the centre of the footprint).

Scale: the two wheel centres are 501 px apart, and the wheelbase is 2.913 m (manufacturer data, sources.json "dims"), so
171.99 px/m. At that scale the drawing's length is 0.9 % short of the real 5.385 m and its roof 2 % low of the real 1.443 m:
the overhangs are stretched by K_OH and the heights above the axle by K_Y so the model meets the published dimensions.
The blueprint's front view is not drawn to scale (its width / height is 1.24, the real car's 1.38): only its proportions
across the car are used (grille and lamp widths as fractions of the body width).
Values without a reference are design choices and say so.
"""
import numpy as np

# ---- published dimensions (sources.json "dims") -----------------------------------------------------------------------
L = 5.385          # overall length
W = 1.986          # body width without mirrors
H = 1.443          # height (unladen)
WB = 2.913         # wheelbase
TRACK_F = 1.610
TRACK_R = 1.666
TYRE = (225, 60, 16)                                   # P225/60R16, the police / fleet car's tyre (sources.json "tyre")
WR = (TYRE[2] * 25.4 + 2 * TYRE[0] * TYRE[1] / 100) / 2000   # tyre radius, 0.338 m
TW = TYRE[0] / 1000
RIM_W = 7 * 0.0254                                     # 16 x 7 steel wheel (design choice: a usual rim for a 225 tyre)
PAINT_SRGB = (0.95, 0.68, 0.06)                         # taxi yellow as photographed in daylight (preview only; the game
                                                       # paints it with its own palette's taxi yellow)

# ---- blueprint pixels -> metres -----------------------------------------------------------------------------------------
PX_M = 171.99
X_FA, X_RA = 188.01, 689.01        # wheel centres, image x
Y_AXLE, Y_GROUND = 193.0, 251.0    # wheel centre and tyre bottom, image y
K_OH = 1.0198                      # overhang stretch (length 5.337 m in the drawing -> 5.385 m)
K_Y = 1.0273                       # height stretch above the axle (roof 1.413 m in the drawing -> 1.443 m)
Z_FA = L / 2 - (X_FA - 6.0) / PX_M * K_OH      # front axle z (the front bumper is image x 6)
Z_RA = Z_FA - WB


def zmap(x):
    x = np.asarray(x, float)
    mid = Z_FA - (x - X_FA) / PX_M
    front = Z_FA + (X_FA - x) / PX_M * K_OH
    rear = Z_RA - (x - X_RA) / PX_M * K_OH
    return np.where(x < X_FA, front, np.where(x > X_RA, rear, mid))


def ymap(y):
    y = np.asarray(y, float)
    above = WR + (Y_AXLE - y) / PX_M * K_Y
    below = WR * (Y_GROUND - y) / (Y_GROUND - Y_AXLE)
    return np.where(y < Y_AXLE, above, below)


def zy(pts):
    """[(x px, y px)] -> (N, 2) array of (z, y) metres."""
    a = np.asarray(pts, float)
    return np.stack([zmap(a[:, 0]), ymap(a[:, 1])], axis=1)


# ---- side view tables (image px) ----------------------------------------------------------------------------------------
# the top silhouette, hood front edge to boot lid rear edge (traced every 6 px by tools/cars/refs/trace_profile.py)
TOP_PX = [(48, 104), (54, 102), (60, 100), (66, 98), (72, 97), (78, 96), (84, 95), (90, 94), (96, 94), (102, 93), (108, 92),
          (114, 92), (120, 91), (126, 90), (132, 90), (138, 89), (144, 89), (150, 88), (156, 88), (162, 87), (168, 86.5),
          (174, 86), (180, 86), (186, 85), (192, 85), (198, 84.5), (204, 84), (210, 84), (216, 83.5), (222, 83), (228, 82.5),
          (234, 82), (240, 82), (246, 81.5), (252, 81), (264, 81), (276, 81), (288, 81), (296, 80.8), (300, 80),
          (306, 76), (312, 72), (318, 68), (324, 64), (330, 60.3), (336, 57), (342, 53.3), (348, 50), (354, 46.5), (360, 43.2),
          (366, 40), (372, 36.6), (378, 33.4), (384, 30.3), (390, 27.3), (396, 24.4), (402, 21.6), (408, 19.2), (414, 17.2),
          (420, 15.4), (426, 13.6), (432, 12.0), (438, 10.6), (444, 9.4), (450, 8.6), (456, 8.2), (462, 8), (500, 8), (540, 8),
          (558, 8.2), (570, 8.6), (582, 9.0), (594, 9.5), (600, 10), (612, 11), (624, 12.6), (636, 14.6), (648, 17), (654, 18.6),
          (660, 20.3), (666, 22.2), (672, 24.2), (678, 26.6), (684, 29.1), (690, 31.8), (696, 34.7), (702, 37.8), (708, 41.1),
          (714, 44.8), (720, 48.9), (726, 53.2), (732, 57.6), (738, 62.2), (744, 66.6), (748, 69.8), (752, 71), (768, 71.2),
          (786, 72), (804, 72.6), (822, 73.2), (840, 74), (858, 74.7), (876, 75.2), (885, 76)]
# the nose and tail on the centreline, top to bottom
NOSE_PX = [(48, 104), (44.5, 107), (41, 111), (38, 116), (35.5, 123), (33.5, 130), (32, 137), (30, 138.2), (24, 140.6),
           (18, 142), (12, 145.5), (8.5, 148.5), (6.8, 153), (6.0, 160), (6.0, 168), (6.4, 176), (8, 183), (11.5, 189),
           (16, 193.2), (21, 195.6), (26, 198.5), (29, 202), (31, 205)]
TAIL_PX = [(885, 76), (888, 79), (891, 84), (894, 91), (897, 100), (900, 110), (903, 120), (905.5, 127.5), (909, 130),
           (914, 131.5), (919, 133.5), (922.5, 137), (924.6, 143), (925, 152), (925, 162), (924.4, 171), (922, 178),
           (918, 184), (913, 188.5), (906, 191.5), (898, 193.5)]
# glasshouse: bottom of the side glass (the belt), and the top of the side glass (the rail) back to the rear door glass,
# then the edge of the rear window, a few px inside the silhouette
BELT_PX = [(300, 81), (330, 81.4), (400, 81.5), (480, 81.6), (560, 82.2), (620, 83.0), (668, 84.0), (700, 82.5), (748, 79.5)]
RAIL_PX = [(300, 80.5), (306, 79), (322, 72.5), (340, 63.2), (360, 51.8), (380, 41.6), (400, 32.4), (420, 25.6), (440, 21.6),
           (460, 19.8), (480, 19.1), (540, 18.6), (600, 19.0), (624, 21.6), (648, 26.5), (672, 31.5), (696, 39.5), (720, 53.5),
           (748, 73)]
# side window openings (glass), the mirror sail and the pillars between them
DLO_FRONT_PX = [(369, 81.6), (481, 81.6), (497, 20.2), (480, 19.6), (460, 20.3), (440, 22.1), (420, 26.1), (400, 32.9),
                (380, 42.1), (369, 48.5)]
SAIL_PX = [(320, 81.6), (369, 81.6), (369, 48.5), (360, 53.6), (340, 64.8), (322, 75.0)]
DLO_REAR_PX = [(513, 81.8), (577, 82.3), (577, 19.4), (520, 19.3)]
DLO_VENT_PX = [(584, 82.4), (657.5, 83.4), (657, 70), (653, 56), (646, 43), (637, 33), (624, 25.5), (606, 20.6), (584, 19.6)]
# panel gaps seen from the side (top to bottom)
GAP_FRONT_DOOR_PX = [(305, 82), (301, 95), (299, 110), (298, 130), (298, 150), (298, 170), (300, 185), (304, 198), (310, 213)]
GAP_B_PX = [(493, 83), (492, 100), (491, 120), (490, 145), (490, 170), (491.5, 190), (494.5, 205), (496.5, 213)]
GAP_REAR_DOOR_PX = [(668, 85), (668, 98), (666, 107), (659, 117), (646, 126.5), (633, 136), (624, 147), (619, 160),
                    (616.5, 175), (615.5, 195), (615.5, 213)]
# wheel openings: circles about the axles, 74 px radius
ARCH_R = 74.0 / PX_M * 1.012       # (the mean of the horizontal and vertical stretch)
# lamps, seen from the side
HEADLAMP_PX = [(32, 140), (48, 113), (95, 115.5), (102, 119), (105.5, 125), (106, 140)]
AMBER_PX = [(61, 120.5), (93, 120.5), (98, 124), (99, 136), (61, 136)]
TAILLAMP_PX = [(862, 86), (880, 84.5), (889, 88), (895, 99), (899, 112), (901, 128.5), (862, 128.5)]
FUEL_DOOR = dict(z=float(zmap(802.5)), y=float(ymap(106)), r=12.5 / PX_M)
HANDLE_FRONT_PX = (462.5, 487.5, 89.5, 98.5)
HANDLE_REAR_PX = (614.5, 640.0, 89.5, 98.5)

# ---- heights read off the side view -------------------------------------------------------------------------------------
Y_ROCKER = float(ymap(212.5))          # bottom of the door skins
Y_LOWER_CREASE = float(ymap(193.0))    # the crease along the bottom of the doors
Y_BUMPER_F_TOP = float(ymap(146.0))    # front bumper top, at the side
Y_BUMPER_R_TOP = float(ymap(129.0))    # rear bumper top
Y_RUB_F = (float(ymap(162.0)), float(ymap(157.0)))   # front bumper rub strip, bottom and top
Y_RUB_R = (float(ymap(150.0)), float(ymap(143.0)))
Y_FRONT_BOTTOM = float(ymap(205.0))    # air dam lip, centre
Y_REAR_BOTTOM = float(ymap(193.5))
Z_ARCH_F = (float(zmap(264.0)), float(zmap(115.0)))   # front wheel opening, rear and front edge at the rocker
Z_ARCH_R = (float(zmap(763.0)), float(zmap(615.0)))

# ---- across the car (front and rear views; fractions of the half-width) -------------------------------------------------
# front view: body 304 px wide (68..372); grille 152..290; headlamps 72..148 and 292..368; local vertical scale 209 px/m at the
# hood edge (image y 720 = the side view's 0.870 m)
GRILLE = dict(half_w=69 / 152 * W / 2, top=0.832, bottom=0.617, r=0.06)
# the slot across the lower bumper (design choice read off the reference photos: the lower third of the bumper face, behind the
# front plate's lower edge, nearly as wide as the grille and lamps together)
INTAKE = dict(half_w=0.62, bottom=0.335, top=0.39, r=0.02)
HEADLAMP_INNER_X = 72 / 152 * W / 2
# rear view: body 302 px wide (473..776); tail lamps 480..530 and 719..770; vertical scale 187.5 px/m from the boot top
TAIL_INNER_X = 94.5 / 151 * W / 2
TAIL_Y = (0.731, 0.987)
REAR_PLATE_Y = (0.755, 0.885)

# ---- section shape (design choices fitted to the front and rear views and the photos) -----------------------------------
# half-width of the body side as a fraction of W/2, by height: flat slab sides, tucked in under the lower crease and rolled in
# at the shoulder
SIDE_R = [(0.20, 0.952), (0.24, 0.964), (0.30, 0.977), (Y_LOWER_CREASE - 0.006, 0.983), (Y_LOWER_CREASE + 0.006, 0.994),
          (0.45, 0.999), (0.58, 1.0), (0.70, 0.998), (0.80, 0.993), (0.88, 0.984), (0.93, 0.975), (0.98, 0.962), (1.02, 0.952)]
# plan view: the body is widest at the B pillar and narrows a little toward both ends (design choice: about 1 cm)
PLAN_BARREL = 0.010
# corners in plan (superellipse exponents: higher = squarer). Front: the bumper corner is fuller than the lamp corner above it.
FRONT_CORNER_Z = float(zmap(115.0)) + 0.005       # the front quadrant starts at the front edge of the wheel opening
REAR_CORNER_Z = float(zmap(763.0)) - 0.005
N_FRONT = [(0.25, 3.2), (0.45, 3.4), (0.62, 3.2), (0.68, 2.9), (0.82, 2.7), (0.88, 2.6)]
N_REAR = [(0.30, 3.6), (0.55, 4.0), (0.72, 4.2), (0.76, 4.0), (1.00, 3.8), (1.06, 3.6)]
# greenhouse across the car (front view: the roof is 0.79 of the body width 10 cm below the top)
X_RAIL_ROOF = 0.786
X_RAIL_APILLAR_FOOT = 0.865
X_RAIL_CPILLAR_FOOT = 0.880
GLASS_IN = 0.062          # side glass base inboard of the shoulder
ROOF_CROWN = 0.052        # roof centre above the rail roll, m
HOOD_CROWN = 0.016
HOOD_RIDGE_X = (0.455, 0.600)   # the raised centre of the bonnet: half-width at the front and at the cowl
HOOD_RIDGE_H = 0.016
DECK_CROWN = 0.022
SHOULDER_DROP = 0.028      # how far the shoulder rolls down into the side
