"""Prova preliminare per docs/algoritmi/frigo.md, §9.3. Solo dati sintetici.

Non fa parte dell'app: serve a scegliere il metodo, non a promettere numeri.
La simulazione vera starà in packages/domain (frigo.md, A.8).

    python3 docs/algoritmi/prove/frigo_prova.py

Una casa con 8 cose da tenere sempre, un anno, spesa ogni 7 giorni, 200 semi.
"none" = solo «Finito»; "naive" = media sugli intervalli tra acquisti;
"pinned" = il metodo del documento (cicli con fine nota, domande, p* = 0,35).
"""
import math
import random

DAYS = 365
TRIP = 7  # weekly shopping
QLO = 0.25  # domande solo tra il 25% e il 75%
FS = [0.0, 0.5, 0.9]  # quota del consumo segnata con «Ho cucinato»


class Est:
    """Estimator. mode: 'pinned' (ours), 'naive' (EWMA of purchase intervals), 'none'."""

    def __init__(self, mode, alpha=0.3, z=1.0):
        self.mode, self.alpha, self.z = mode, alpha, z
        self.r = None  # packs/day
        self.v = 0.0
        self.n = 0.0
        self.pin_t, self.pin_l, self.bought = 0, 0.0, 0.0
        self.flag = False
        self.last_q = -99
        self.last_purchase = None
        self.lot = None
        self.rec = 0.0  # recorded recipe consumption since the pin
        self.rr = None  # rhythm of recorded consumption

    def observe(self, rate, w=1.0):
        a = self.alpha * w
        if self.r is None:
            self.r, self.v = rate, (0.5 * rate) ** 2
        else:
            d = rate - self.r
            self.r += a * d
            self.v = (1 - a) * (self.v + a * d * d)
        self.n = min(10, self.n * (1 - a) + 1) if self.n else 1

    def total(self):
        return (self.r or 0.0) + (self.rr or 0.0)

    def level(self, t):
        if self.r is None:
            return None
        return max(0.0, self.pin_l + self.bought - self.rec - self.r * (t - self.pin_t))

    def pin(self, t, lvl):
        dt = t - self.pin_t
        if self.mode == "pinned" and dt >= 1:
            consumed = self.pin_l + self.bought - lvl
            if consumed >= 0:
                self.observe(max(0.0, consumed - self.rec) / dt)
                a = self.alpha
                self.rr = self.rec / dt if self.rr is None else self.rr + a * (self.rec / dt - self.rr)
        self.pin_t, self.pin_l, self.bought, self.rec = t, lvl, 0.0, 0.0

    def upper(self, t, lvl_min):
        # "c'è ancora" (>= lvl_min): rate cannot exceed this
        dt = t - self.pin_t
        if self.r is None or dt < 1:
            return
        rmax = (self.pin_l + self.bought - self.rec - lvl_min) / dt
        if 0 < rmax < self.r:
            self.r = 0.5 * self.r + 0.5 * rmax
        lv = self.level(t)
        if self.mode == "pinned" and lv is not None and lv < lvl_min + 0.1:
            self.pin_t, self.pin_l, self.bought, self.rec = t, lvl_min + 0.1, 0.0, 0.0

    def purchase(self, t, q, chip, suggested=False):
        if self.mode == "naive":
            if self.last_purchase is not None and t > self.last_purchase:
                self.observe(q / (t - self.last_purchase))
            self.last_purchase = t
            self.pin_t, self.pin_l, self.bought = t, q, 0.0
            self.flag = False
            return
        if chip == "finito":
            self.pin(t, 0.0)
        elif chip == "ancora":
            self.upper(t, 0.25)
        elif not self.flag and not suggested and self.r is not None:
            # bought on her own, not because we said so: weak "it was finished"
            dt = t - self.pin_t
            consumed = self.pin_l + self.bought
            if dt >= 1:
                self.observe(max(0.0, consumed - self.rec) / dt, 0.5)
            self.pin_t, self.pin_l, self.bought, self.rec = t, 0.0, 0.0, 0.0
        elif self.r is None:
            self.pin_t, self.pin_l, self.bought, self.rec = t, 0.0, 0.0, 0.0
        self.bought += q
        self.flag = False

    def should_buy(self, t):
        if self.flag:
            return True
        if self.mode == "none" or self.r is None:
            return False
        return self.p_out(t, TRIP) >= self.z

    def p_out(self, t, h=0):
        if self.r is None:
            return 0.5 if t - self.pin_t >= 7 else 0.0
        lv = self.level(t)
        span = (t - self.pin_t) + h
        tot = self.total()
        sd = math.sqrt(self.v * span * span + (0.7 ** 2) * tot * tot * max(span, 1) + 1e-12)
        mean_left = lv - tot * h
        return 0.5 * math.erfc(mean_left / (sd * math.sqrt(2)))


def run(mode, seed, p_fin=0.6, p_chip=0.3, p_ans=0.7, questions=True, k_items=8, alpha=0.3, z=1.0):
    rng = random.Random(seed)
    items = []
    for _ in range(k_items):
        cyc = rng.uniform(5, 40)
        items.append({"lam": 1 / cyc, "lvl": 1.0, "est": Est(mode, alpha, z), "out_since": None, "f": rng.choice(FS)})
    # regimes
    vac = set()
    for _ in range(2):
        s = rng.randrange(20, DAYS - 20)
        vac.update(range(s, s + 10))
    guests = set()
    for _ in range(2):
        s = rng.randrange(20, DAYS - 20)
        guests.update(range(s, s + 7))
    m = {"stockouts": 0, "out_days": 0, "flag_buys": 0, "false": 0, "questions": 0, "useful_q": 0, "stock": 0.0}
    asked_today = None
    for t in range(DAYS):
        mult = 0 if t in vac else (2 if t in guests else 1)
        for it in items:
            if it["lvl"] > 0:
                c = min(it["lvl"], it["lam"] * mult * rng.gammavariate(2, 0.5))
                it["lvl"] = max(0.0, it["lvl"] - c)
                e = it["est"]
                if mode == "pinned":
                    e.rec += c * it["f"]
                if it["lvl"] == 0:
                    m["stockouts"] += 1
                    it["out_since"] = t
                    if rng.random() < p_fin:
                        it["est"].pin(t, 0.0)
                        it["est"].flag = True
            if it["lvl"] == 0:
                m["out_days"] += 1
            m["stock"] += it["lvl"]
        # one question per day, pinned mode only
        if questions and mode == "pinned":
            nxt = TRIP - (t % TRIP)
            cand = [(it["est"].p_out(t, nxt), i) for i, it in enumerate(items)
                    if not it["est"].flag and t - it["est"].last_q >= 3]
            cand = [c for c in cand if QLO <= c[0] <= 1 - QLO] if nxt <= 2 or nxt == TRIP else []
            if cand:
                _, i = min((abs(p - 0.5), i) for p, i in cand)
                it = items[i]
                it["est"].last_q = t
                m["questions"] += 1
                if rng.random() < p_ans:
                    if it["lvl"] == 0:
                        it["est"].pin(t, 0.0)
                        it["est"].flag = True
                        m["useful_q"] += 1
                    elif it["lvl"] < 0.25:
                        it["est"].pin(t, 0.12)
                        it["est"].flag = True
                        m["useful_q"] += 1
                    else:
                        it["est"].upper(t, 0.25)
        if t % TRIP == 0:
            for it in items:
                e = it["est"]
                flagged = e.should_buy(t)
                saw_out = it["lvl"] == 0
                if flagged or saw_out:
                    if flagged and not saw_out:
                        m["flag_buys"] += 1
                        if it["lvl"] >= it["lam"] * TRIP * 1.3 + 0.25:
                            m["false"] += 1
                    chip = None
                    if rng.random() < p_chip:
                        chip = "finito" if it["lvl"] == 0 else "ancora"
                    if saw_out and chip is None and mode == "pinned" and not e.flag:
                        chip = "finito"  # she bought it because she saw it empty
                    n = 1.0
                    if mode != "none" and e.r is not None:
                        lv = e.level(t) or 0.0
                        n = max(1.0, math.ceil(e.total() * 2 * TRIP - lv))
                    e.purchase(t, n, chip, suggested=flagged)
                    it["lvl"] += n
                    it["out_since"] = None
    yrs = k_items  # item-years
    return {k: (v / yrs) for k, v in m.items()}


def average(mode, z=0.35):
    acc = {}
    seeds = range(200)
    for seed in seeds:
        for k, v in run(mode, seed, z=z).items():
            acc[k] = acc.get(k, 0) + v / len(seeds)
    return acc


def main():
    global FS
    rows = [
        ("Solo «Finito»", "none", [0.0, 0.5, 0.9]),
        ("Intervalli tra acquisti", "naive", [0.0, 0.5, 0.9]),
        ("Il nostro, 90% delle ricette segnate", "pinned", [0.9]),
        ("Il nostro, ricette segnate in parte (0/50/90%)", "pinned", [0.0, 0.5, 0.9]),
        ("Il nostro, nessuna ricetta segnata", "pinned", [0.0]),
    ]
    print("| Modo | Finiti all'anno, per cosa | Falsi allarmi | Scorta media, per cosa | Domande a settimana, per casa |")
    print("|---|---|---|---|---|")
    for label, mode, fs in rows:
        FS = fs
        a = average(mode)
        fa = f"{a['false'] / a['flag_buys']:.0%}" if a["flag_buys"] else "—"
        print(f"| {label} | {a['stockouts']:.1f} | {fa} | {a['stock'] / DAYS:.1f} | {a['questions'] * 8 / 52:.1f} |")


if __name__ == "__main__":
    main()
