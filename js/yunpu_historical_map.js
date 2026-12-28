// 歷代韻部分合圖（實驗）— 資料由 tools/yunpu/build_historical_map.py 生成
(function (global) {
    const SVG_NS = "http://www.w3.org/2000/svg";

    function esc(s) {
        return String(s ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function assetVersion() {
        const el = document.currentScript
            || Array.from(document.scripts).find(s => /yunpu_historical_map\.js/.test(s.src));
        if (!el || !el.src) return "";
        try {
            return new URL(el.src, window.location.href).searchParams.get("v") || "";
        } catch (_e) {
            return "";
        }
    }

    function withVersion(url) {
        const v = assetVersion();
        if (!v) return url;
        return url + (url.includes("?") ? "&" : "?") + "v=" + encodeURIComponent(v);
    }

    function filterData(data, options) {
        const opts = options || {};
        const periodKeys = new Set(opts.periods || []);
        const labels = opts.period_labels || {};
        const allowed = Array.isArray(opts.allowed_rhymes) ? new Set(opts.allowed_rhymes) : null;
        const periods = (data.periods || [])
            .filter(p => !periodKeys.size || periodKeys.has(p.key))
            .map(p => labels[p.key] ? Object.assign({}, p, { label: labels[p.key] }) : p);
        const cells = {};
        const usedRows = new Set();
        for (const p of periods) {
            for (const r of data.rows || []) {
                const src = (data.cells || {})[`${p.key}|${r.key}`];
                if (!src) continue;
                const blocks = [];
                for (const b of src.sources || []) {
                    if ((b.source || "").includes("*") || (b.source || "").includes("＊")) continue;
                    const rhymes = (b.rhymes || []).filter(rb =>
                        !(rb.r || "").includes("*") && !(rb.r || "").includes("＊")
                        && (!allowed || allowed.has(rb.r)));
                    if (rhymes.length) blocks.push(Object.assign({}, b, { rhymes }));
                }
                if (blocks.length) {
                    cells[`${p.key}|${r.key}`] = Object.assign({}, src, { sources: blocks });
                    usedRows.add(r.key);
                }
            }
        }
        for (const key of Object.keys(cells)) {
            cells[key].exceptions = (cells[key].exceptions || []).filter(e => usedRows.has(e.row));
        }
        return Object.assign({}, data, {
            periods,
            rows: (data.rows || []).filter(r => usedRows.has(r.key)),
            cells,
        });
    }

    function rhymeChars(rb) {
        const set = new Set();
        for (const g of rb.groups || []) {
            for (const ch of Array.from(g.chars || "")) set.add(ch);
        }
        return set;
    }

    function jaccard(a, b) {
        if (!a.size || !b.size) return 0;
        let inter = 0;
        for (const x of a) if (b.has(x)) inter++;
        return inter / (a.size + b.size - inter);
    }

    function sharedCount(a, b) {
        if (!a || !b || !a.size || !b.size) return 0;
        let n = 0;
        for (const x of a) if (b.has(x)) n++;
        return n;
    }

    function buildEdges(nodeList) {
        const byPeriod = new Map();
        for (const n of nodeList) {
            if (!byPeriod.has(n.periodIndex)) byPeriod.set(n.periodIndex, []);
            byPeriod.get(n.periodIndex).push(n);
        }
        const periodIdxs = Array.from(byPeriod.keys()).sort((a, b) => a - b);
        const edges = [];
        const seen = new Set();
        for (let pi = 0; pi + 1 < periodIdxs.length; pi++) {
            const lefts = byPeriod.get(periodIdxs[pi]) || [];
            const rights = byPeriod.get(periodIdxs[pi + 1]) || [];
            for (const ln of lefts) {
                const add = (rn, kind, weight) => {
                    const key = `${ln.id}>${rn.id}`;
                    if (seen.has(key)) return;
                    seen.add(key);
                    edges.push({ from: ln, to: rn, kind, weight });
                };
                for (const rn of rights) {
                    if (rn.rhyme === ln.rhyme) {
                        const hasChar = sharedCount(ln.chars, rn.chars) > 0;
                        const hasSf = sharedCount(ln.sfs, rn.sfs) > 0;
                        add(rn, hasChar ? "same" : (hasSf ? "same-sf" : "same-weak"), 1);
                    }
                }
                // 不同中古韻之間不建立連線（即使字表相同或相似）
            }
        }
        return edges;
    }

    function drawEdges(container, nodeList) {
        const grid = container.querySelector(".historical-grid");
        if (!grid) return;
        const old = grid.querySelector(".hist-edges-svg");
        if (old) old.remove();
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "hist-edges-svg");
        const width = grid.scrollWidth;
        const height = grid.scrollHeight;
        svg.setAttribute("width", String(width));
        svg.setAttribute("height", String(height));
        svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
        grid.appendChild(svg);
        const base = grid.getBoundingClientRect();
        const positions = new Map();
        for (const n of nodeList) {
            const el = document.getElementById(n.id);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (!r.width && !r.height) continue;
            positions.set(n.id, {
                left: r.left - base.left,
                right: r.right - base.left,
                top: r.top - base.top,
                bottom: r.bottom - base.top,
                cy: (r.top + r.bottom) / 2 - base.top,
            });
        }
        const hiddenKinds = container._histHiddenKinds || new Set();
        for (const e of buildEdges(nodeList)) {
            if (hiddenKinds.has(e.kind)) continue;
            const a = positions.get(e.from.id);
            const b = positions.get(e.to.id);
            if (!a || !b) continue;
            const x1 = a.right + 2;
            const y1 = a.cy;
            const x2 = b.left - 2;
            const y2 = b.cy;
            const d = `M ${x1} ${y1} L ${x2} ${y2}`;
            const g = document.createElementNS(SVG_NS, "g");
            g.setAttribute("class", "hist-edge");
            g.setAttribute("data-from", e.from.id);
            g.setAttribute("data-to", e.to.id);
            const path = document.createElementNS(SVG_NS, "path");
            path.setAttribute("d", d);
            path.setAttribute("fill", "none");
            const stroke = e.kind === "same" ? "#7b6b54" : (e.kind === "same-sf" ? "#7b6b54" : (e.kind === "same-weak" ? "#c08a3e" : "#3f78b5"));
            if (e.kind === "same") {
                path.setAttribute("stroke-width", "1.25");
                path.setAttribute("stroke-opacity", "0.48");
            } else if (e.kind === "same-sf") {
                path.setAttribute("stroke-width", "1");
                path.setAttribute("stroke-opacity", "0.38");
                path.setAttribute("stroke-dasharray", "4 3");
            } else if (e.kind === "same-weak") {
                path.setAttribute("stroke-width", "0.9");
                path.setAttribute("stroke-opacity", "0.13");
                path.setAttribute("stroke-dasharray", "3 3");
            } else {
                path.setAttribute("stroke-width", "1");
                path.setAttribute("stroke-opacity", "0.36");
            }
            path.setAttribute("stroke", stroke);
            g.appendChild(path);
            for (const [cx, cy] of [[x1, y1], [x2, y2]]) {
                const dot = document.createElementNS(SVG_NS, "circle");
                dot.setAttribute("cx", String(cx));
                dot.setAttribute("cy", String(cy));
                dot.setAttribute("r", "2.2");
                dot.setAttribute("fill", stroke);
                dot.setAttribute("fill-opacity", "0.85");
                g.appendChild(dot);
            }
            svg.appendChild(g);
        }
        updateHighlight(container);
    }

    function updateHighlight(container) {
        const grid = container.querySelector(".historical-grid");
        if (!grid) return;
        const active = container._histHover || container._histSelected;
        const related = new Set();
        for (const g of grid.querySelectorAll(".hist-edge")) {
            const from = g.getAttribute("data-from");
            const to = g.getAttribute("data-to");
            const hit = !!active && (from === active || to === active);
            g.classList.toggle("hist-edge-active", hit);
            g.classList.toggle("hist-edge-dim", !!active && !hit);
            if (hit) { related.add(from); related.add(to); }
        }
        const activeMeta = active ? container._histNodeMetaById?.get(active) : null;
        const activeChars = activeMeta ? activeMeta.chars : null;
        for (const n of grid.querySelectorAll(".hist-node")) {
            const isRelated = related.has(n.id) && n.id !== active;
            n.classList.toggle("hist-node-selected", n.id === active);
            n.classList.toggle("hist-node-related", isRelated);
            for (const chEl of n.querySelectorAll(".hist-char")) {
                chEl.classList.toggle(
                    "hist-char-match",
                    !!(isRelated && activeChars && activeChars.has(chEl.textContent))
                );
            }
        }
    }

    function nodeLines(rb) {
        const groups = rb.groups || [];
        const parts = groups.map(g => {
            const sf = g.sf && g.sf !== "?" ? g.sf + ":" : "";
            return sf + g.chars;
        });
        return parts.join(" ");
    }

    function charSpans(chars) {
        return Array.from(chars || "")
            .map(ch => `<span class="hist-char">${esc(ch)}</span>`)
            .join("");
    }

    function renderNodeBody(rb, mode, ybOrders, ybGlobalOrder) {
        const groups = rb.groups || [];
        if (mode !== "yb") {
            return groups.map(g => {
                const sf = g.sf && g.sf !== "?"
                    ? `<span class="hist-sf">[${esc(g.sf)}]</span>`
                    : "";
                return `<span class="hist-sf-group">${sf}${charSpans(g.chars)}</span>`;
            }).join(" ");
        }
        // 上古韻部模式：先按 yb 分組，組內仍按聲符排列
        const byYb = new Map();
        for (const g of groups) {
            const yb = g.yb || "?";
            if (!byYb.has(yb)) byYb.set(yb, new Map());
            const sfMap = byYb.get(yb);
            const sf = g.sf || "?";
            if (!sfMap.has(sf)) sfMap.set(sf, new Set());
            for (const ch of Array.from(g.chars || "")) sfMap.get(sf).add(ch);
        }
        const order = (ybOrders && ybOrders[rb.r]) || ybGlobalOrder || [];
        const rank = new Map(order.map((c, i) => [c, i]));
        const globalRank = new Map((ybGlobalOrder || []).map((c, i) => [c, i]));
        const rankOf = (c) => {
            if (rank.has(c)) return rank.get(c);
            if (globalRank.has(c)) return 10000 + globalRank.get(c);
            return 20000;
        };
        const codesOf = (yb) => yb === "?" ? ["?"] : yb.split("/");
        const labels = Array.from(byYb.keys());
        const sizeOf = (yb) => {
            let n = 0;
            for (const chars of byYb.get(yb).values()) n += chars.size;
            return n;
        };
        labels.sort((a, b) => {
            if (a === "?" && b !== "?") return 1;
            if (b === "?" && a !== "?") return -1;
            const ca = codesOf(a).map(rankOf);
            const cb = codesOf(b).map(rankOf);
            const n = Math.max(ca.length, cb.length);
            for (let i = 0; i < n; i++) {
                const va = i < ca.length ? ca[i] : -1;
                const vb = i < cb.length ? cb[i] : -1;
                if (va !== vb) return va - vb;
            }
            const sa = sizeOf(a), sb = sizeOf(b);
            if (sa !== sb) return sb - sa;
            return a.localeCompare(b);
        });
        return labels.map(yb => {
            const sfMap = byYb.get(yb);
            const sfKeys = Array.from(sfMap.keys()).sort((a, b) => {
                if (a === "?" && b !== "?") return 1;
                if (b === "?" && a !== "?") return -1;
                return a < b ? -1 : (a > b ? 1 : 0);
            });
            const inner = sfKeys.map(sf => {
                const chars = Array.from(sfMap.get(sf)).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
                const sfHtml = sf && sf !== "?" ? `<span class="hist-sf">[${esc(sf)}]</span>` : "";
                return `<span class="hist-sf-group">${sfHtml}${charSpans(chars.join(""))}</span>`;
            }).join(" ");
            return `<span class="hist-yb-group"><span class="hist-yb">${esc(yb)}</span> ${inner}</span>`;
        }).join(" ");
    }

    function renderNodeBrief(rb, ybOrders, ybGlobalOrder) {
        const groups = rb.groups || [];
        const order = (ybOrders && ybOrders[rb.r]) || ybGlobalOrder || [];
        const rank = new Map(order.map((c, i) => [c, i]));
        const globalRank = new Map((ybGlobalOrder || []).map((c, i) => [c, i]));
        const rankOf = (c) => {
            if (rank.has(c)) return rank.get(c);
            if (globalRank.has(c)) return 10000 + globalRank.get(c);
            return 20000;
        };
        const labels = Array.from(new Set(groups.map(g => g.yb || "?")));
        labels.sort((a, b) => {
            if (a === "?" && b !== "?") return 1;
            if (b === "?" && a !== "?") return -1;
            const ca = (a === "?" ? ["?"] : a.split("/")).map(rankOf);
            const cb = (b === "?" ? ["?"] : b.split("/")).map(rankOf);
            const n = Math.max(ca.length, cb.length);
            for (let i = 0; i < n; i++) {
                const va = i < ca.length ? ca[i] : -1;
                const vb = i < cb.length ? cb[i] : -1;
                if (va !== vb) return va - vb;
            }
            return a.localeCompare(b);
        });
        const ybs = labels.slice(0, 3).join("、") + (labels.length > 3 ? "…" : "");
        const sfSet = new Set();
        for (const g of groups) {
            const sf = g.sf || "?";
            if (sf !== "?") sfSet.add(sf);
        }
        const sfs = Array.from(sfSet);
        const sfText = sfs.slice(0, 3).join("、") + (sfs.length > 3 ? "…" : "");
        const examples = [];
        for (const g of groups) {
            for (const ch of Array.from(g.chars || "")) {
                if (!examples.includes(ch)) examples.push(ch);
                if (examples.length >= 5) break;
            }
            if (examples.length >= 5) break;
        }
        return [
            ybs ? `<span class="hist-brief-yb">韻 ${esc(ybs)}</span>` : "",
            sfText ? `<span class="hist-brief-sf">符 ${esc(sfText)}</span>` : "",
            examples.length ? `<span class="hist-brief-ex">例 ${charSpans(examples.join(""))}</span>` : "",
        ].join("");
    }

    function renderNode(rb, ci, nodeMeta, nodeSerial, mode, ybOrders, ybGlobalOrder) {
        const id = `hist-node-${nodeSerial.n++}`;
        const chars = rhymeChars(rb);
        const sfs = new Set((rb.groups || []).map(g => g.sf).filter(s => s && s !== "?"));
        const sfCount = sfs.size;
        nodeMeta.push({ id, rhyme: rb.r, periodIndex: ci, chars, sfs, rb });
        const collapsed = chars.size > 120 ? " collapsed" : "";
        const toggle = collapsed ? "▸" : "▾";
        const body = renderNodeBody(rb, mode, ybOrders, ybGlobalOrder);
        const brief = renderNodeBrief(rb, ybOrders, ybGlobalOrder);
        return `<div class="hist-node${collapsed}" id="${id}" data-rhyme="${esc(rb.r)}" data-period="${ci}">
            <div class="hist-node-head">
                <span class="hist-node-title">${esc(rb.r)}</span>
                <span class="hist-node-summary">${chars.size}字/${sfCount}符</span>
                <span class="hist-node-controls">
                    <button class="hist-node-btn hist-node-up" title="韻格上移" aria-label="韻格上移">▲</button>
                    <button class="hist-node-btn hist-node-down" title="韻格下移" aria-label="韻格下移">▼</button>
                    <button class="hist-node-toggle" title="摺叠／展開" aria-label="摺叠／展開">${toggle}</button>
                </span>
            </div>
            <div class="hist-node-brief">${brief}</div>
            <div class="hist-node-body">${body}</div>
        </div>`;
    }

    function fmtGroupsHtml(groups, fallback) {
        if (Array.isArray(groups) && groups.length) {
            return groups.map(g => {
                const sf = g.sf && g.sf !== "?"
                    ? `<span class="hist-sf">[${esc(g.sf)}]</span>`
                    : "";
                return `${sf}${esc(g.chars)}`;
            }).join(" ");
        }
        return esc(fallback || "");
    }

    function fmtGroupsPlain(item) {
        if (Array.isArray(item.groups) && item.groups.length) {
            return item.groups.map(g =>
                (g.sf && g.sf !== "?" ? `[${g.sf}]` : "") + g.chars).join(" ");
        }
        return item.chars || "";
    }

    function renderData(container, data, jsonUrl, options) {
        const charMode = container._histCharMode || "yb";
        if (!container._histHiddenKinds) container._histHiddenKinds = new Set();
        const hiddenKinds = container._histHiddenKinds;
        const hideAdjust = !!container._histHideAdjust;
        const periods = data.periods || [];
        const cells = data.cells || {};
        let rows = data.rows || [];
        // 只選陰聲韻時：把入聲韻部列移到對應陰聲列附近
        const yinRhymeSet = new Set(data.yin_rhymes || []);
        if (yinRhymeSet.size) {
            const visibleRhymes = new Set();
            for (const c of Object.values(cells)) {
                for (const b of c.sources || []) {
                    for (const rb of b.rhymes || []) visibleRhymes.add(rb.r);
                }
            }
            const yinOnly = visibleRhymes.size > 0
                && Array.from(visibleRhymes).every(r => yinRhymeSet.has(r));
            if (yinOnly && Array.isArray(data.yin_only_order) && data.yin_only_order.length) {
                const rank = new Map(data.yin_only_order.map((k, i) => [k, i]));
                const orig = new Map(rows.map((r, i) => [r.key, i]));
                rows = rows.slice().sort((a, b) => {
                    const ra = rank.has(a.key) ? rank.get(a.key) : 1000000 + (orig.get(a.key) || 0);
                    const rb = rank.has(b.key) ? rank.get(b.key) : 1000000 + (orig.get(b.key) || 0);
                    return ra - rb;
                });
                data.rows = rows;
            }
        }
        const gridTemplate = `86px repeat(${periods.length}, 300px)`;
        const nodeMeta = [];
        const nodeSerial = { n: 0 };
        const blockMap = new Map();
        let groupSerial = 0;
        const header = `<div class="hist-row hist-header" style="grid-template-columns:${gridTemplate}">
            <div class="hist-corner">上古韻部</div>
            ${periods.map(p => `<div class="hist-period" style="background:${esc(p.color || "#eee")}">
                <div class="hist-period-name">${esc(p.label)}</div>
                <div class="hist-period-dates">${esc(p.dates || "")}</div>
            </div>`).join("")}
        </div>`;
        const body = rows.map(r => {
            const cellHtml = periods.map((p, ci) => {
                const cell = cells[`${p.key}|${r.key}`];
                if (!cell) return `<div class="hist-period-cell"></div>`;
                const groups = (cell.sources || []).map(block => {
                    const blockKey = `${p.key}|${r.key}|${block.source || ""}|${groupSerial++}`;
                    blockMap.set(blockKey, block);
                    const title = block.source ? `<div class="hist-group-title">${esc(block.source)}</div>` : "";
                    const nodes = (block.rhymes || [])
                        .map(rb => renderNode(rb, ci, nodeMeta, nodeSerial, charMode, data.yb_orders, data.yb_global_order)).join("");
                    const clean = (items) => (items || []).filter(x => x.r && x.r !== "?");
                    const cross = (block.cross || []).length
                        ? `<div class="hist-cross-wrap">${block.cross.map(e => {
                            const itemList = (items) => clean(items).map(x =>
                                `<span class="hist-cross-r">${esc(x.r)}</span> ${fmtGroupsHtml(x.groups, x.chars)}`).join(" ");
                            const exampleList = (e.examples || []).map(ex => {
                                const here = clean(ex.here).map(x => `${x.r} ${fmtGroupsPlain(x)}`).join(" ");
                                const other = clean(ex.other).map(x => `${x.r} ${fmtGroupsPlain(x)}`).join(" ");
                                if (!here && !other) return "";
                                return `<div class="hist-cross-line">例：${esc(here)} ／ ${esc(other)}</div>`;
                            }).join("");
                            return `<details class="hist-cross-node"><summary>跨部同押：${esc(e.row)} ${e.count}次</summary><div class="hist-cross-body">
                                <div class="hist-cross-line"><b>本部韻</b> ${itemList(e.here)}</div>
                                <div class="hist-cross-line"><b>${esc(e.row)}韻</b> ${itemList(e.other)}</div>
                                ${exampleList}
                            </div></details>`;
                        }).join("")}</div>`
                        : "";
                    const sep = cross ? '<hr class="hist-cross-sep" />' : "";
                    return `<div class="hist-group" data-block-key="${esc(blockKey)}">${title}<div class="hist-rhyme-nodes">${nodes}</div>${sep}${cross}</div>`;
                }).join("");
                return `<div class="hist-period-cell">${groups}</div>`;
            }).join("");
            return `<div class="hist-row" data-row-key="${esc(r.key)}" style="grid-template-columns:${gridTemplate}">
                <div class="hist-row-label">
                    <span class="hist-row-label-text">${esc(r.label)}</span>
                    <span class="hist-row-controls">
                        <button class="hist-row-btn hist-row-up" title="上移">▲</button>
                        <button class="hist-row-btn hist-row-down" title="下移">▼</button>
                    </span>
                </div>${cellHtml}
            </div>`;
        }).join("");

        const stats = data.stats || {};
        const periodNames = periods.map(p => p.label).join("、") || "（無）";
        const allowed = Array.isArray(options && options.allowed_rhymes) ? options.allowed_rhymes : null;
        const filterSummary = [
            `欄位：${periodNames}`,
            allowed ? `韻篩選：${allowed.length} 韻（${allowed.join("")}）` : "韻篩選：全部",
        ].join("；");
        const periodPart = periods.length
            ? periods.slice(0, 4).map(p => p.label).join("-") + (periods.length > 4 ? "等" : "")
            : "無時期";
        const allowedPart = !allowed
            ? "全韻"
            : (allowed.join("").length <= 16 ? allowed.join("") : `${allowed.length}韻`);
        container._histExportSummary = `${periodPart}_${allowedPart}`;
        container.innerHTML = `
            <div class="historical-map-shell hide-cross">
                <div class="historical-map-toolbar">
                    <div class="hist-title-wrap">
                        <strong title="每列＝上古韻部；每部由多個中古韻格子上下組成。實線＝同韻且共字；棕虛線＝同韻且共聲符；淡橙虛線＝同韻但無共字／聲符。">${esc(data.title || "歷代韻部離合圖")}</strong>
                        <span class="hist-hint">點格子高亮／摺叠；空白拖曳平移</span>
                    </div>
                    <div class="hist-actions">
                        <label class="hist-toggle hist-mode-label">字表
                            <select id="hist-char-mode" class="hist-mode-select">
                                <option value="yb"${charMode === "yb" ? " selected" : ""}>上古韻部</option>
                                <option value="sf"${charMode === "sf" ? " selected" : ""}>聲符</option>
                            </select>
                        </label>
                        <details class="hist-link-menu" title="勾選要顯示的連線類型">
                            <summary class="hist-link-summary">連線</summary>
                            <div class="hist-link-menu-body">
                                <label><input type="checkbox" data-hide-kind="same-sf"${hiddenKinds.has("same-sf") ? "" : " checked"} /> <span class="hist-swatch hist-swatch-sf"></span>同韻共聲符</label>
                                <label><input type="checkbox" data-hide-kind="same-weak"${hiddenKinds.has("same-weak") ? "" : " checked"} /> <span class="hist-swatch hist-swatch-weak"></span>同韻無共字</label>
                            </div>
                        </details>
                        <label class="hist-toggle" title="顯示調整韻部／韻格位置的小按鈕"><input type="checkbox" id="hist-adjust-toggle"${hideAdjust ? "" : " checked"} /> ▲▼</label>
                        <label class="hist-toggle"><input type="checkbox" id="hist-cross-toggle" /> 跨部同押</label>
                        <button class="contact-tab" id="hist-auto-rows" title="嘗試把有連線的韻部排在相近位置">自動排列</button>
                        <button class="contact-tab" id="hist-collapse-all">摺叠</button>
                        <button class="contact-tab" id="hist-expand-all">展開</button>
                        <button class="contact-tab" id="hist-download-drawio" title="下載可編輯 drawio">drawio</button>
                        <button class="contact-tab" id="hist-download-json" title="下載目前 JSON">JSON</button>
                        <button class="contact-tab" id="hist-download-svg" title="下載 SVG 圖片">SVG</button>
                        <button class="contact-tab" id="hist-download-png" title="下載 PNG 圖片">PNG</button>
                    </div>
                </div>
                <div class="hist-filter-summary">${esc(filterSummary)} · ${rows.length} 部/${periods.length} 期 · 字次 ${stats.token_assignments || 0}（未分類 ${stats.unclassified_chars || stats.unknown_chars || 0}）</div>
                <div class="historical-map-scroll">
                    <div class="historical-grid${hideAdjust ? " hide-adjust" : ""}">${header}${body}</div>
                </div>
            </div>`;

        const grid = container.querySelector(".historical-grid");
        const nodeMetaById = new Map(nodeMeta.map(n => [n.id, n]));
        container._histNodeMetaById = nodeMetaById;
        container._histNodeMeta = nodeMeta;
        const syncGroupOrder = (groupEl) => {
            if (!groupEl) return;
            const block = blockMap.get(groupEl.dataset.blockKey || "");
            if (!block) return;
            const box = groupEl.querySelector(".hist-rhyme-nodes");
            if (!box) return;
            const ordered = Array.from(box.querySelectorAll(":scope > .hist-node"))
                .map(el => nodeMetaById.get(el.id)?.rb).filter(Boolean);
            if (ordered.length === (block.rhymes || []).length) block.rhymes = ordered;
            const nodes = Array.from(box.querySelectorAll(":scope > .hist-node"));
            nodes.forEach((el, i) => {
                const up = el.querySelector(".hist-node-up");
                const down = el.querySelector(".hist-node-down");
                if (up) up.disabled = i === 0;
                if (down) down.disabled = i === nodes.length - 1;
            });
        };
        const smartOrderGroupNodes = () => {
            if (!grid) return;
            const groups = [];
            const groupByPeriod = new Map();
            for (const box of grid.querySelectorAll(".hist-rhyme-nodes")) {
                const groupEl = box.closest(".hist-group");
                const nodes = Array.from(box.querySelectorAll(":scope > .hist-node")).map((el, idx) => {
                    const meta = nodeMetaById.get(el.id);
                    return { el, id: el.id, orig: idx, period: meta ? meta.periodIndex : 0 };
                });
                if (!nodes.length) continue;
                const g = { box, blockKey: groupEl ? (groupEl.dataset.blockKey || "") : "", nodes, period: nodes[0].period };
                groups.push(g);
                if (!groupByPeriod.has(g.period)) groupByPeriod.set(g.period, []);
                groupByPeriod.get(g.period).push(g);
            }
            if (!groups.some(g => g.nodes.length > 1)) return;
            const adj = new Map();
            for (const e of buildEdges(nodeMeta)) {
                const w = e.kind === "same" ? 3 : (e.kind === "same-sf" ? 2 : (e.kind === "same-weak" ? 0.15 : 1));
                if (!adj.has(e.from.id)) adj.set(e.from.id, []);
                if (!adj.has(e.to.id)) adj.set(e.to.id, []);
                adj.get(e.from.id).push({ id: e.to.id, w });
                adj.get(e.to.id).push({ id: e.from.id, w });
            }
            const rankMap = new Map();
            const setRanks = (g) => {
                const n = g.nodes.length;
                g.nodes.forEach((nd, i) => rankMap.set(nd.id, n > 1 ? i / (n - 1) : 0.5));
            };
            groups.forEach(setRanks);
            const periodOrder = Array.from(groupByPeriod.keys()).sort((a, b) => a - b);
            for (let pass = 0; pass < 4; pass++) {
                const seq = pass % 2 === 0 ? periodOrder : periodOrder.slice().reverse();
                for (const p of seq) {
                    for (const g of groupByPeriod.get(p)) {
                        if (g.nodes.length < 2) continue;
                        const scored = g.nodes.map(nd => {
                            let total = 0, wsum = 0;
                            for (const link of adj.get(nd.id) || []) {
                                const r = rankMap.get(link.id);
                                if (r === undefined) continue;
                                total += r * link.w;
                                wsum += link.w;
                            }
                            const fallback = rankMap.get(nd.id) ?? 0.5;
                            return { nd, score: wsum ? total / wsum : fallback, orig: nd.orig };
                        });
                        scored.sort((a, b) => a.score - b.score || a.orig - b.orig);
                        const newOrder = scored.map(s => s.nd);
                        if (newOrder.some((nd, i) => nd.id !== g.nodes[i].id)) {
                            g.nodes = newOrder;
                            for (const nd of newOrder) g.box.appendChild(nd.el);
                            setRanks(g);
                        }
                    }
                }
            }
            for (const g of groups) {
                const block = blockMap.get(g.blockKey);
                if (!block) continue;
                const ordered = g.nodes.map(nd => nodeMetaById.get(nd.id)?.rb).filter(Boolean);
                if (ordered.length === (block.rhymes || []).length) block.rhymes = ordered;
            }
        };
        // 預設保留資料指定順序（例如 -t 韻類順序），不自動用連線重排韻格
        for (const box of grid.querySelectorAll(".hist-rhyme-nodes")) {
            syncGroupOrder(box.closest(".hist-group"));
        }
        const refreshEdges = () => {
            if (grid) requestAnimationFrame(() => drawEdges(container, nodeMeta));
        };
        const charModeSelect = container.querySelector("#hist-char-mode");
        if (charModeSelect) {
            charModeSelect.addEventListener("change", () => {
                const mode = charModeSelect.value;
                container._histCharMode = mode;
                for (const n of nodeMeta) {
                    const el = document.getElementById(n.id);
                    const bodyEl = el ? el.querySelector(".hist-node-body") : null;
                    if (bodyEl) bodyEl.innerHTML = renderNodeBody(n.rb, mode, data.yb_orders, data.yb_global_order);
                }
                const metaMap = container._histNodeMetaById;
                if (metaMap) {
                    for (const n of nodeMeta) {
                        const el = document.getElementById(n.id);
                        if (el) {
                            el.querySelectorAll(".hist-char").forEach(chEl => {
                                chEl.classList.remove("hist-char-match");
                            });
                        }
                    }
                }
                refreshEdges();
                updateHighlight(container);
            });
        }
        const toggleNode = (node) => {
            if (!node) return;
            node.classList.toggle("collapsed");
            const t = node.querySelector(".hist-node-toggle");
            if (t) t.textContent = node.classList.contains("collapsed") ? "▸" : "▾";
            refreshEdges();
        };
        for (const btn of container.querySelectorAll(".hist-node-toggle")) {
            btn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                toggleNode(btn.closest(".hist-node"));
            });
        }
        for (const btn of container.querySelectorAll(".hist-node-up, .hist-node-down")) {
            btn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                const node = btn.closest(".hist-node");
                if (!node) return;
                const box = node.closest(".hist-rhyme-nodes");
                if (!box) return;
                if (btn.classList.contains("hist-node-up")) {
                    const prev = node.previousElementSibling;
                    if (prev && prev.classList.contains("hist-node")) {
                        box.insertBefore(node, prev);
                    }
                } else {
                    const next = node.nextElementSibling;
                    if (next && next.classList.contains("hist-node")) {
                        box.insertBefore(next, node);
                    }
                }
                syncGroupOrder(node.closest(".hist-group"));
                refreshEdges();
            });
        }
        for (const n of container.querySelectorAll(".hist-node")) {
            n.addEventListener("mouseenter", () => {
                container._histHover = n.id;
                updateHighlight(container);
            });
            n.addEventListener("mouseleave", () => {
                if (container._histHover === n.id) container._histHover = null;
                updateHighlight(container);
            });
            n.addEventListener("click", () => {
                container._histSelected = container._histSelected === n.id ? null : n.id;
                updateHighlight(container);
            });
            n.addEventListener("dblclick", () => toggleNode(n));
        }
        const scrollBox = container.querySelector(".historical-map-scroll");
        if (scrollBox) {
            scrollBox.addEventListener("click", (ev) => {
                if (!ev.target.closest(".hist-node") && !ev.target.closest(".hist-cross-node")) {
                    container._histSelected = null;
                    updateHighlight(container);
                }
            });
            scrollBox.addEventListener("scroll", () => {
                if (grid) grid.classList.toggle("hist-scrolled", scrollBox.scrollTop > 8);
            }, { passive: true });
            // 空白區域按住拖曳平移（grab / grabbing）
            if (container._histPanMove) document.removeEventListener("mousemove", container._histPanMove);
            if (container._histPanUp) document.removeEventListener("mouseup", container._histPanUp);
            let panning = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
            scrollBox.addEventListener("mousedown", (ev) => {
                if (ev.button !== 0) return;
                if (ev.target.closest(".hist-node, details, summary, button, input, a, .hist-row-label")) return;
                panning = true;
                startX = ev.clientX; startY = ev.clientY;
                startLeft = scrollBox.scrollLeft; startTop = scrollBox.scrollTop;
                scrollBox.classList.add("hist-panning");
                ev.preventDefault();
            });
            const onPanMove = (ev) => {
                if (!panning) return;
                scrollBox.scrollLeft = startLeft - (ev.clientX - startX);
                scrollBox.scrollTop = startTop - (ev.clientY - startY);
            };
            const onPanUp = () => {
                if (!panning) return;
                panning = false;
                scrollBox.classList.remove("hist-panning");
            };
            document.addEventListener("mousemove", onPanMove);
            document.addEventListener("mouseup", onPanUp);
            container._histPanMove = onPanMove;
            container._histPanUp = onPanUp;
        }
        const collapseAll = container.querySelector("#hist-collapse-all");
        if (collapseAll) {
            collapseAll.addEventListener("click", () => {
                for (const n of container.querySelectorAll(".hist-node")) {
                    n.classList.add("collapsed");
                    const t = n.querySelector(".hist-node-toggle");
                    if (t) t.textContent = "▸";
                }
                refreshEdges();
            });
        }
        const expandAll = container.querySelector("#hist-expand-all");
        if (expandAll) {
            expandAll.addEventListener("click", () => {
                for (const n of container.querySelectorAll(".hist-node")) {
                    n.classList.remove("collapsed");
                    const t = n.querySelector(".hist-node-toggle");
                    if (t) t.textContent = "▾";
                }
                refreshEdges();
            });
        }
        const getDataRows = () => Array.from(container.querySelectorAll(".historical-grid > .hist-row:not(.hist-header)"));
        const updateRowControls = () => {
            const rs = getDataRows();
            rs.forEach((row, i) => {
                const up = row.querySelector(".hist-row-up");
                const down = row.querySelector(".hist-row-down");
                if (up) up.disabled = i === 0;
                if (down) down.disabled = i === rs.length - 1;
            });
            refreshEdges();
        };
        for (const row of getDataRows()) {
            const up = row.querySelector(".hist-row-up");
            const down = row.querySelector(".hist-row-down");
            if (up) {
                up.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    const prev = row.previousElementSibling;
                    if (prev && !prev.classList.contains("hist-header")) {
                        row.parentNode.insertBefore(row, prev);
                        updateRowControls();
                    }
                });
            }
            if (down) {
                down.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    const next = row.nextElementSibling;
                    if (next) {
                        row.parentNode.insertBefore(next, row);
                        updateRowControls();
                    }
                });
            }
            const label = row.querySelector(".hist-row-label");
            if (label) {
                label.draggable = true;
                label.title = "可拖曳調整列位置";
                label.addEventListener("dragstart", (ev) => {
                    if (ev.dataTransfer) {
                        ev.dataTransfer.effectAllowed = "move";
                        try { ev.dataTransfer.setData("text/plain", row.dataset.rowKey || ""); } catch (_e) {}
                    }
                    row.classList.add("hist-row-dragging");
                });
                label.addEventListener("dragend", () => {
                    row.classList.remove("hist-row-dragging");
                    updateRowControls();
                });
            }
        }
        if (grid) {
            grid.addEventListener("dragover", (ev) => {
                const dragging = grid.querySelector(".hist-row-dragging");
                if (!dragging) return;
                ev.preventDefault();
                const target = ev.target.closest(".hist-row:not(.hist-header)");
                if (!target || target === dragging) return;
                const rect = target.getBoundingClientRect();
                const after = ev.clientY > rect.top + rect.height / 2;
                grid.insertBefore(dragging, after ? target.nextSibling : target);
            });
        }
        const autoRows = container.querySelector("#hist-auto-rows");
        if (autoRows) {
            autoRows.addEventListener("click", () => {
                const rs = getDataRows();
                if (rs.length < 2) return;
                const rowByKey = new Map(rs.map(r => [r.dataset.rowKey, r]));
                const nodeRow = new Map();
                for (const n of nodeMeta) {
                    const el = document.getElementById(n.id);
                    const rowEl = el ? el.closest(".hist-row") : null;
                    if (rowEl) nodeRow.set(n.id, rowEl.dataset.rowKey);
                }
                const pairWeight = new Map();
                for (const e of buildEdges(nodeMeta)) {
                    const a = nodeRow.get(e.from.id);
                    const b = nodeRow.get(e.to.id);
                    if (!a || !b || a === b) continue;
                    const key = a < b ? `${a}||${b}` : `${b}||${a}`;
                    const w = (e.kind === "same" ? 3 : (e.kind === "same-sf" ? 2 : (e.kind === "same-weak" ? 0.2 : 1)));
                    pairWeight.set(key, (pairWeight.get(key) || 0) + w);
                }
                let order = rs.map(r => r.dataset.rowKey);
                const cost = (arr) => {
                    const idx = new Map(arr.map((k, i) => [k, i]));
                    let total = 0;
                    for (const [key, w] of pairWeight) {
                        const [a, b] = key.split("||");
                        if (idx.has(a) && idx.has(b)) total += w * Math.abs(idx.get(a) - idx.get(b));
                    }
                    return total;
                };
                // 插入式局部搜尋：每次把一列抽起，嘗試放到所有位置，取成本最低者。
                let improved = true;
                let guard = 0;
                let best = cost(order);
                while (improved && guard++ < 30) {
                    improved = false;
                    for (let i = 0; i < order.length; i++) {
                        const key = order[i];
                        const rest = order.slice();
                        rest.splice(i, 1);
                        let bestJ = i;
                        let bestC = best;
                        for (let j = 0; j <= rest.length; j++) {
                            if (j === i) continue;
                            const cand = rest.slice();
                            cand.splice(j, 0, key);
                            const c = cost(cand);
                            if (c + 1e-9 < bestC) {
                                bestC = c;
                                bestJ = j;
                            }
                        }
                        if (bestJ !== i) {
                            order = rest.slice();
                            order.splice(bestJ, 0, key);
                            best = bestC;
                            improved = true;
                        }
                    }
                }
                const gridEl = container.querySelector(".historical-grid");
                if (!gridEl) return;
                for (const key of order) {
                    const el = rowByKey.get(key);
                    if (el) gridEl.appendChild(el);
                }
                updateRowControls();
            });
        }
        for (const cb of container.querySelectorAll("input[data-hide-kind]")) {
            cb.addEventListener("change", () => {
                const kind = cb.getAttribute("data-hide-kind");
                if (cb.checked) hiddenKinds.delete(kind);
                else hiddenKinds.add(kind);
                refreshEdges();
            });
        }
        const adjustToggle = container.querySelector("#hist-adjust-toggle");
        if (adjustToggle) {
            adjustToggle.addEventListener("change", () => {
                const hide = !adjustToggle.checked;
                container._histHideAdjust = hide;
                if (grid) grid.classList.toggle("hide-adjust", hide);
            });
        }
        const crossToggle = container.querySelector("#hist-cross-toggle");
        if (crossToggle) {
            crossToggle.addEventListener("change", () => {
                const shell = container.querySelector(".historical-map-shell");
                if (shell) shell.classList.toggle("hide-cross", !crossToggle.checked);
                refreshEdges();
            });
        }
        const dl = container.querySelector("#hist-download-drawio");
        if (dl) {
            dl.addEventListener("click", () => {
                const showCross = !container.querySelector("#hist-cross-toggle")
                    || container.querySelector("#hist-cross-toggle").checked;
                downloadText(mapExportBaseName(container) + ".drawio", buildDrawio(data, showCross, hiddenKinds), "application/xml");
            });
        }
        const dlJson = container.querySelector("#hist-download-json");
        if (dlJson) {
            dlJson.addEventListener("click", () => {
                downloadText(mapExportBaseName(container) + ".json", JSON.stringify(data), "application/json");
            });
        }
        const dlSvg = container.querySelector("#hist-download-svg");
        if (dlSvg) {
            dlSvg.addEventListener("click", () => {
                const result = buildMapSvg(container);
                if (result) downloadText(mapExportBaseName(container) + ".svg", result.svg, "image/svg+xml;charset=utf-8");
            });
        }
        const dlPng = container.querySelector("#hist-download-png");
        if (dlPng) {
            dlPng.addEventListener("click", () => downloadMapPng(container));
        }
        if (grid) drawEdges(container, nodeMeta);
        updateRowControls();
        refreshEdges();
        if (window.ResizeObserver && grid) {
            if (container._histRO) container._histRO.disconnect();
            container._histRO = new ResizeObserver(refreshEdges);
            container._histRO.observe(grid);
        }
    }

    function escXml(s) {
        return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
            .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function escHtml(s) {
        return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function estimateNodeHeight(rb, charsPerLine) {
        let visual = 0;
        for (const g of rb.groups || []) {
            const text = (g.sf && g.sf !== "?" ? g.sf + ":" : "") + (g.chars || "");
            visual += Math.max(1, Math.ceil(Array.from(text).length / charsPerLine));
        }
        return Math.max(44, 22 + visual * 12 + 16);
    }

    function buildDrawio(data, includeCross = true, hiddenKinds = new Set()) {
        const periods = data.periods || [];
        const rows = data.rows || [];
        const cells = data.cells || {};
        const colW = 540;
        const colGap = 210; // 相鄰朝代間距，留給連線與端點
        const left = 92;
        const top = 82;
        const rowGap = 30;
        const groupPad = 8;
        const groupW = colW - 2 * groupPad;
        const nodeW = groupW - 2 * groupPad;
        const charsPerLine = 34;

        const layouts = [];
        const rowHeights = [];
        for (const r of rows) {
            let rowH = 80;
            const periodLayouts = [];
            periods.forEach((p, ci) => {
                const cell = cells[`${p.key}|${r.key}`];
                const colX = left + ci * (colW + colGap);
                if (!cell) {
                    periodLayouts.push(null);
                    return;
                }
                let cy = 0;
                const groups = [];
                for (const block of cell.sources || []) {
                    const titleH = 24;
                    const nodes = [];
                    let nodeY = titleH;
                    for (const rb of block.rhymes || []) {
                        const h = estimateNodeHeight(rb, charsPerLine);
                        nodes.push({ rb, x: colX + 2, y: cy + nodeY, w: groupW - 4, h });
                        nodeY += h;
                    }
                    let crossBox = null;
                    const clean = (items) => (items || []).filter(x => x.r && x.r !== "?");
                    const crossLines = [];
                    for (const e of (includeCross ? (block.cross || []) : [])) {
                        crossLines.push(`跨部同押：${e.row} ${e.count}次`);
                        const fmt = (items) => clean(items).map(x => `${x.r} ${fmtGroupsPlain(x)}`).join(" ");
                        if (clean(e.here).length) crossLines.push(`  本部韻 ${fmt(e.here)}`);
                        if (clean(e.other).length) crossLines.push(`  ${e.row}韻 ${fmt(e.other)}`);
                        for (const ex of (e.examples || []).slice(0, 2)) {
                            const here = clean(ex.here).map(x => `${x.r} ${fmtGroupsPlain(x)}`).join(" ");
                            const other = clean(ex.other).map(x => `${x.r} ${fmtGroupsPlain(x)}`).join(" ");
                            if (here || other) crossLines.push(`  例：${here} ／ ${other}`);
                        }
                    }
                    if (crossLines.length) {
                        const visual = crossLines.reduce((n, line) => n + Math.max(1, Math.ceil(Array.from(line).length / 32)), 0);
                        const ch = Math.max(28, visual * 12 + 14);
                        crossBox = { text: crossLines.join(String.fromCharCode(10)), y: cy + nodeY + 4, h: ch };
                        nodeY += ch + 6;
                    }
                    const gh = Math.max(titleH + 20, nodeY + 2);
                    groups.push({ block, x: colX, y: cy, w: groupW, h: gh, nodes, crossBox });
                    cy += gh + 10;
                }
                periodLayouts.push({ groups, height: cy });
                rowH = Math.max(rowH, cy);
            });
            layouts.push(periodLayouts);
            rowHeights.push(rowH);
        }
        const rowTops = [];
        let y = top;
        for (const h of rowHeights) {
            rowTops.push(y);
            y += h + rowGap;
        }
        const H = y + 24;
        const W = left + periods.length * (colW + colGap);
        const out = [];
        out.push('<?xml version="1.0" encoding="UTF-8"?>');
        out.push('<mxfile host="app.diagrams.net" modified="2026-12-26T00:00:00.000Z" agent="yunpu" version="24.0.0" type="device">');
        out.push('  <diagram id="historical-rhyme-map" name="歷代韻部分合圖">');
        out.push(`    <mxGraphModel dx="1600" dy="1000" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="0" page="1" pageScale="1" pageWidth="${W}" pageHeight="${H}" math="0" shadow="0">`);
        out.push('      <root><mxCell id="0" /><mxCell id="1" parent="0" />');

        periods.forEach((p, ci) => {
            const x = left + ci * (colW + colGap);
            const text = p.label + String.fromCharCode(10) + (p.dates || "");
            const val = escXml(text).split(String.fromCharCode(10)).join("&#10;");
            out.push(`<mxCell id="col${ci}" value="${val}" style="rounded=1;arcSize=8;whiteSpace=wrap;html=1;fillColor=${p.color || "#eee"};strokeColor=#8a7f6a;fontSize=13;fontStyle=1;" vertex="1" parent="1"><mxGeometry x="${x}" y="16" width="${colW - 2}" height="44" as="geometry" /></mxCell>`);
        });
        rows.forEach((r, ri) => {
            out.push(`<mxCell id="row${ri}" value="${escXml(r.label)}" style="text;html=1;strokeColor=none;fillColor=none;align=center;verticalAlign=middle;fontSize=14;fontStyle=1;fontColor=#5c4b35;" vertex="1" parent="1"><mxGeometry x="6" y="${rowTops[ri]}" width="78" height="${rowHeights[ri]}" as="geometry" /></mxCell>`);
        });

        const edgeNodes = [];
        layouts.forEach((periodLayouts, ri) => {
            periodLayouts.forEach((layout, ci) => {
                if (!layout) return;
                const yBase = rowTops[ri];
                layout.groups.forEach((g, gi) => {
                    const gx = g.x;
                    const gy = yBase + g.y;
                    if (g.block.source) {
                        // 部的背景透明，避免遮住連線端點；小圓角虛線框
                        out.push(`<mxCell id="g_${ri}_${ci}_${gi}" value="${escXml("〔" + g.block.source + "〕")}" style="rounded=0;arcSize=0;dashed=0;strokeWidth=1.5;whiteSpace=wrap;html=1;align=left;verticalAlign=top;spacingLeft=6;spacingTop=3;fontSize=10;fontStyle=1;fontColor=#6b5a40;fillColor=none;strokeColor=#a9987d;" vertex="1" parent="1"><mxGeometry x="${gx}" y="${gy}" width="${g.w}" height="${g.h}" as="geometry" /></mxCell>`);
                    }
                    g.nodes.forEach((n, ni) => {
                        const nid = `n_${ri}_${ci}_${gi}_${ni}`;
                        const rb = n.rb;
                        const body = (rb.groups || []).map(gg => {
                            const sf = gg.sf && gg.sf !== "?" ? `<font color="#9a7c55">[${escXml(gg.sf)}]</font>` : "";
                            return sf + escXml(gg.chars);
                        }).join(" ");
                        const labelHtml = `<div style="line-height:1.18"><b>${escHtml(rb.r)}</b> <font color="#8a7b68" style="font-size:8px">${rhymeChars(rb).size}字</font><br>${body}</div>`;
                        const style = "rounded=0;arcSize=0;whiteSpace=wrap;html=1;align=left;verticalAlign=top;spacing=7;fontSize=9;fontFamily=Noto Sans Mono,monospace;fillColor=#fffdf8;strokeColor=#b8aa93;";
                        out.push(`<mxCell id="${nid}" value="${escXml(labelHtml)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${n.x}" y="${yBase + n.y}" width="${n.w}" height="${n.h}" as="geometry" /></mxCell>`);
                        edgeNodes.push({
                            id: nid, rhyme: rb.r, periodIndex: ci,
                            chars: rhymeChars(rb),
                            sfs: new Set((rb.groups || []).map(gg => gg.sf).filter(x => x && x !== "?")),
                        });
                    });
                    if (g.crossBox) {
                        const cr = g.crossBox;
                        const html = escHtml(cr.text).split(String.fromCharCode(10)).join("<br>");
                        out.push(`<mxCell id="x_${ri}_${ci}_${gi}" value="${escXml(html)}" style="text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=top;fontSize=8;fontColor=#b33;spacing=2;" vertex="1" parent="1"><mxGeometry x="${gx + 4}" y="${yBase + cr.y}" width="${g.w - 8}" height="${cr.h}" as="geometry" /></mxCell>`);
                    }
                });
            });
        });

        Array.from(buildEdges(edgeNodes)).filter(e => !hiddenKinds.has(e.kind)).forEach((e, idx) => {
            const style = e.kind === "same"
                ? "curved=0;startArrow=oval;endArrow=oval;startFill=1;endFill=1;startSize=5;endSize=5;html=1;strokeColor=#7b6b54;strokeWidth=1.2;opacity=55;exitX=1;exitY=0.5;entryX=0;entryY=0.5;exitDx=0;exitDy=0;entryDx=0;entryDy=0;"
                : (e.kind === "same-sf"
                    ? "curved=0;startArrow=oval;endArrow=oval;startFill=1;endFill=1;startSize=4;endSize=4;html=1;strokeColor=#7b6b54;strokeWidth=1;dashed=1;opacity=38;exitX=1;exitY=0.5;entryX=0;entryY=0.5;exitDx=0;exitDy=0;entryDx=0;entryDy=0;"
                    : (e.kind === "same-weak"
                        ? "curved=0;startArrow=oval;endArrow=oval;startFill=1;endFill=1;startSize=4;endSize=4;html=1;strokeColor=#c08a3e;strokeWidth=1;dashed=1;opacity=13;exitX=1;exitY=0.5;entryX=0;entryY=0.5;exitDx=0;exitDy=0;entryDx=0;entryDy=0;"
                        : "curved=0;startArrow=oval;endArrow=oval;startFill=1;endFill=1;startSize=4;endSize=4;html=1;strokeColor=#3f78b5;strokeWidth=1;dashed=0;opacity=40;exitX=1;exitY=0.5;entryX=0;entryY=0.5;exitDx=0;exitDy=0;entryDx=0;entryDy=0;"));
            out.push(`<mxCell id="e_${idx}" style="${style}" edge="1" parent="1" source="${e.from.id}" target="${e.to.id}"><mxGeometry relative="1" as="geometry" /></mxCell>`);
        });

        out.push('      </root>');
        out.push('    </mxGraphModel>');
        out.push('  </diagram>');
        out.push('</mxfile>');
        return out.join(String.fromCharCode(10));
    }

    function collectPageStyles() {
        let css = "";
        for (const sheet of Array.from(document.styleSheets || [])) {
            try {
                for (const rule of Array.from(sheet.cssRules || [])) {
                    const text = rule.cssText || "";
                    if (text.startsWith("@font-face")) continue;
                    css += text + String.fromCharCode(10);
                }
            } catch (e) {
                // 跨來源樣式表跳過
            }
        }
        return css;
    }

    function mapExportBaseName(container) {
        const raw = "歷代韻部離合圖" + (container && container._histExportSummary ? "_" + container._histExportSummary : "");
        const safe = raw.replace(/[\/:*?"<>|\s]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120);
        return safe || "歷代韻部離合圖";
    }

    function buildMapSvg(container) {
        const grid = container.querySelector(".historical-grid");
        if (!grid) return null;
        // 先按目前實際版面重畫連線，確保匯出時連線與節點對得上
        const nodeMeta = container._histNodeMeta;
        if (nodeMeta) drawEdges(container, nodeMeta);
        const clone = grid.cloneNode(true);
        clone.classList.add("hist-export");
        const shell = container.querySelector(".historical-map-shell");
        if (shell && shell.classList.contains("hide-cross")) {
            clone.querySelectorAll(".hist-cross-wrap, .hist-cross-sep").forEach(el => el.remove());
        }
        clone.querySelectorAll(".hist-node-selected, .hist-node-related").forEach(el => {
            el.classList.remove("hist-node-selected", "hist-node-related");
        });
        clone.querySelectorAll(".hist-edge-active, .hist-edge-dim").forEach(el => {
            el.classList.remove("hist-edge-active", "hist-edge-dim");
        });
        // 固定繼承自原頁面的字體／行高，避免 SVG foreignObject 與量測時字體不同造成換行與高度差
        const gridStyle = getComputedStyle(grid);
        clone.style.fontFamily = gridStyle.fontFamily;
        clone.style.fontSize = gridStyle.fontSize;
        clone.style.fontWeight = gridStyle.fontWeight;
        clone.style.fontStyle = gridStyle.fontStyle;
        // 保留相對行高（例如 line-height:1.3），否則子元素不同字級的行高會被固定成 15.6px
        const lh = gridStyle.lineHeight;
        const baseFs = parseFloat(gridStyle.fontSize);
        if (/px$/.test(lh) && baseFs > 0) {
            clone.style.lineHeight = String(parseFloat(lh) / baseFs);
        } else {
            clone.style.lineHeight = lh;
        }
        clone.style.letterSpacing = gridStyle.letterSpacing;
        clone.style.color = gridStyle.color;
        clone.style.background = "#fffdf8";
        // 以隱藏容器量測實際尺寸，避免固定高度造成底部被裁切
        const holder = document.createElement("div");
        holder.style.cssText = "position:fixed;left:-100000px;top:0;width:max-content;height:auto;background:#fffdf8;z-index:-1;pointer-events:none;";
        holder.appendChild(clone);
        document.body.appendChild(holder);
        let width = 1, height = 1, cloneXml = "";
        try {
            const rect = clone.getBoundingClientRect();
            width = Math.max(1, Math.ceil(rect.width) + 4);
            height = Math.max(1, Math.ceil(rect.height) + 4);
            clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
            cloneXml = new XMLSerializer().serializeToString(clone);
        } finally {
            holder.remove();
        }
        const css = collectPageStyles();
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
            `<style><![CDATA[${css}]]></style>` +
            `<foreignObject x="0" y="0" width="${width}" height="${height}">` +
            `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;min-height:${height}px;background:#fffdf8;">${cloneXml}</div>` +
            `</foreignObject></svg>`;
        return { svg, width, height };
    }

    async function downloadMapPng(container) {
        const built = buildMapSvg(container);
        if (!built) return;
        const { svg, width, height } = built;
        const svgUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        try {
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error("SVG image load failed"));
                img.src = svgUrl;
            });
            const scale = Math.min(2, Math.sqrt(80000000 / Math.max(1, width * height)));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(height * scale));
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#fffdf8";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const png = await new Promise((resolve, reject) => {
                canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG blob failed")), "image/png");
            });
            const url = URL.createObjectURL(png);
            const a = document.createElement("a");
            a.href = url;
            a.download = mapExportBaseName(container) + ".png";
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            console.error("PNG 匯出失敗", err);
            alert("PNG 匯出失敗，請改用 SVG 下載。");
        } finally {
            URL.revokeObjectURL(svgUrl);
        }
    }

    function downloadText(filename, text, mime) {
        const blob = new Blob([text], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function render(container, jsonUrl, _drawioUrl, optionsJson) {
        container.innerHTML = '<div class="hist-loading">正在載入歷代韻部分合資料…</div>';
        try {
            const resp = await fetch(withVersion(jsonUrl), { cache: "no-store" });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const raw = await resp.json();
            let options = {};
            try { options = optionsJson ? JSON.parse(optionsJson) : {}; } catch (_e) {}
            const data = filterData(raw, options);
            renderData(container, data, jsonUrl, options);
        } catch (err) {
            container.innerHTML = `<div class="hist-error">載入歷代韻部分合資料失敗：${esc(err && err.message || err)}</div>`;
        }
    }

    global.yunpuHistoricalMap = { render, renderHistoricalRhymeMap: render };
})(window);