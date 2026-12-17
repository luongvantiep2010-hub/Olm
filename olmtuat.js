
(function () {
    'use strict';

    // ============================================================
    // CONFIG
    // ============================================================

    const XOR_KEY = "1047823200";
    const QUESTION_API =
        "/course/question/get-question-of-ids";

    const CONFIG = {
        auto: true,

        pollMs: 650,

        // Single choice
        afterSelectMs: 400,

        // True / False
        trueFalseAfterSelectMs: 220,

        // Group list
        groupListAfterMoveMs: 150,
        groupListPopupTimeoutMs: 3000,
        groupListMoveTimeoutMs: 3000,

        // Drag text
        dragTextAfterOpenMs: 350,
        dragTextAfterSelectMs: 400,
        dragTextPopupTimeoutMs: 3000,
        dragTextBlankTimeoutMs: 3000,
        dragTextSheetCloseMs: 180,

        // Two list
        twoListAfterOpenMs: 350,
        twoListAfterSelectMs: 400,
        twoListPopupTimeoutMs: 3000,
        twoListVerifyTimeoutMs: 3000,
        twoListSheetCloseMs: 180,

        // Sort-list: click one arrow at a time, verify the adjacent swap.
        sortListAfterMoveMs: 100,
        sortListVerifyTimeoutMs: 2100,

        // Fill me / typed input
        fillMeAfterInputMs: 250,
        fillMeVerifyTimeoutMs: 3000,
        fillMeBlurAfterInputMs: 100,

        beforeCheckMs: 350,

        strictTextFallback: true,
        useShuffleOrder: true,

        // Menu / total-exam fake time
        uiEnabled: true,
        fakeTimeEnabled: false,
        fakeTotalMinutes: 30,

        debug: true
    };

    // ============================================================
    // STATE
    // ============================================================

    let QUESTION_BANK = [];
    let QUESTION_BY_ID = new Map();

    // API q_type=11: keep the authored select-text choices separately.
    // These records are NOT single-choice and must not enter QUESTION_BANK.
    let SELECT_TEXT_BANK = new Map();
    let SELECT_TEXT_BY_INDEX = new Map();
    let SELECT_TEXT_LAST_LOAD_SIZE = 0;

    // API q_type=5: original item sequence for type-sort-list-mobile.
    // Kept independent of single-choice / select-text indices.
    let SORT_LIST_BANK = new Map();
    let SORT_LIST_BY_INDEX = new Map();
    let SORT_LIST_LAST_LOAD_SIZE = 0;

    let busy = false;
    let lastProcessedKey = null;

    // Tổng số câu gợi ý lấy trực tiếp từ API response, kể cả các dạng
    // không được parse vào QUESTION_BANK single-choice.
    let QUESTION_TOTAL_HINT = 0;

    const UI_STORAGE_KEY =
        "olm-auto-ui-v4";

    // Only the current browser tab owns an active exercise timeline.
    // sessionStorage survives a reload but does not mix unrelated tabs.
    const FAKE_EXAM_SESSION_KEY = "olm-auto-real-time-v157";

    const FAKE_EXAM = {
        startedAt: 0,
        targetEndAt: 0,
        startQuestion: 0,
        totalQuestions: 0,
        lastQuestion: 0,
        urlKey: "",
        weights: [],
        cumulative: [],
        waitedKeys: new Set(),
        waitingKey: "",
        waitingUntil: 0,
        scheduleBaseAt: 0,
        observedStartQuestion: 1,
        observedKeys: [],
        totalKnown: false,
        sessionSerial: 0
    };

    // Nạp cấu hình sớm để Auto/Fake đúng ngay từ document-start.
    try {
        const saved =
            JSON.parse(
                localStorage.getItem(
                    UI_STORAGE_KEY
                ) ||
                "null"
            );

        if (saved) {
            if (
                typeof saved.auto ===
                "boolean"
            ) {
                CONFIG.auto =
                    saved.auto;
            }

            if (
                typeof saved.fake ===
                "boolean"
            ) {
                CONFIG.fakeTimeEnabled =
                    saved.fake;
            }

            const minutes =
                Number(
                    saved.minutes
                );

            if (
                Number.isFinite(
                    minutes
                ) &&
                minutes >= 1
            ) {
                CONFIG.fakeTotalMinutes =
                    Math.min(
                        999,
                        Math.max(
                            1,
                            Math.round(
                                minutes
                            )
                        )
                    );
            }
        }

    } catch {}

    // ============================================================
    // LOG
    // ============================================================

    function log(...args) {
        if (!CONFIG.debug)
            return;

        console.log(
            "%c[OLM AUTO]",
            "color:#00c853;font-weight:bold",
            ...args
        );
    }

    function warn(...args) {
        console.warn(
            "[OLM AUTO]",
            ...args
        );
    }

    function error(...args) {
        console.error(
            "[OLM AUTO]",
            ...args
        );
    }

    // ============================================================
    // BASIC UTILS
    // ============================================================

    function sleep(ms) {
        return new Promise(
            resolve =>
                setTimeout(
                    resolve,
                    ms
                )
        );
    }

    function norm(str) {
        return String(
            str || ""
        )
            .normalize("NFC")
            .replace(
                /[\u200B-\u200D\uFEFF]/g,
                ""
            )
            .replace(
                /\s+/g,
                " "
            )
            .trim()
            .toLowerCase();
    }

    function isVisible(el) {
        if (!el)
            return false;

        try {
            const rect =
                el.getBoundingClientRect();

            const style =
                getComputedStyle(el);

            return (
                rect.width > 0 &&
                rect.height > 0 &&
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                style.opacity !== "0"
            );

        } catch {
            return false;
        }
    }

    function isActuallyOnScreen(el) {
        if (
            !el ||
            !isVisible(el)
        ) {
            return false;
        }

        try {
            const r =
                el.getBoundingClientRect();

            return (
                r.width > 0 &&
                r.height > 0 &&
                r.bottom > 0 &&
                r.right > 0 &&
                r.top < window.innerHeight &&
                r.left < window.innerWidth
            );

        } catch {
            return false;
        }
    }

    function toId(value) {
        if (
            value === undefined ||
            value === null ||
            value === ""
        ) {
            return "";
        }

        return String(
            value
        ).trim();
    }

    function uniqueStrings(values) {
        const out = [];
        const seen = new Set();

        for (const value of values) {
            const s =
                String(
                    value || ""
                ).trim();

            if (
                !s ||
                seen.has(s)
            ) {
                continue;
            }

            seen.add(s);
            out.push(s);
        }

        return out;
    }

    function parseMaybeJSON(value) {
        if (
            typeof value !== "string"
        ) {
            return value;
        }

        const text =
            value.trim();

        if (!text)
            return value;

        try {
            return JSON.parse(
                text
            );

        } catch {
            return value;
        }
    }

    // ============================================================
    // LATEX / MATH
    // ============================================================

    function readBraceGroup(
        str,
        start
    ) {
        if (
            str[start] !== "{"
        ) {
            return null;
        }

        let depth = 0;

        for (
            let i = start;
            i < str.length;
            i++
        ) {
            if (
                str[i] === "{"
            ) {
                depth++;
            }

            if (
                str[i] === "}"
            ) {
                depth--;

                if (
                    depth === 0
                ) {
                    return {
                        value:
                            str.slice(
                                start + 1,
                                i
                            ),

                        end:
                            i
                    };
                }
            }
        }

        return null;
    }

    function replaceOneArgCommand(
        input,
        command,
        mapper
    ) {
        let s =
            String(
                input || ""
            );

        const needle =
            "\\" + command;

        let from = 0;

        while (true) {
            const index =
                s.indexOf(
                    needle,
                    from
                );

            if (
                index === -1
            ) {
                break;
            }

            let p =
                index +
                needle.length;

            while (
                /\s/.test(
                    s[p] || ""
                )
            ) {
                p++;
            }

            if (
                s[p] !== "{"
            ) {
                from = p;
                continue;
            }

            const group =
                readBraceGroup(
                    s,
                    p
                );

            if (!group) {
                from = p;
                continue;
            }

            const replacement =
                mapper(
                    group.value
                );

            s =
                s.slice(
                    0,
                    index
                ) +
                replacement +
                s.slice(
                    group.end + 1
                );

            from =
                index +
                replacement.length;
        }

        return s;
    }

    function replaceFracCommands(
        input
    ) {
        let s =
            String(
                input || ""
            );

        const commands = [
            "\\dfrac",
            "\\tfrac",
            "\\frac"
        ];

        for (
            const command
            of commands
        ) {
            let from = 0;

            while (true) {
                const index =
                    s.indexOf(
                        command,
                        from
                    );

                if (
                    index === -1
                ) {
                    break;
                }

                let p =
                    index +
                    command.length;

                while (
                    /\s/.test(
                        s[p] || ""
                    )
                ) {
                    p++;
                }

                if (
                    s[p] !== "{"
                ) {
                    from = p;
                    continue;
                }

                const numerator =
                    readBraceGroup(
                        s,
                        p
                    );

                if (!numerator) {
                    from = p;
                    continue;
                }

                p =
                    numerator.end +
                    1;

                while (
                    /\s/.test(
                        s[p] || ""
                    )
                ) {
                    p++;
                }

                if (
                    s[p] !== "{"
                ) {
                    from = p;
                    continue;
                }

                const denominator =
                    readBraceGroup(
                        s,
                        p
                    );

                if (!denominator) {
                    from = p;
                    continue;
                }

                const replacement =
                    "(" +
                    numerator.value +
                    ")/(" +
                    denominator.value +
                    ")";

                s =
                    s.slice(
                        0,
                        index
                    ) +
                    replacement +
                    s.slice(
                        denominator.end + 1
                    );

                from =
                    index +
                    replacement.length;
            }
        }

        return s;
    }

    function replaceSqrtCommands(
        input
    ) {
        let s =
            String(
                input || ""
            );

        let from = 0;

        while (true) {
            const index =
                s.indexOf(
                    "\\sqrt",
                    from
                );

            if (
                index === -1
            ) {
                break;
            }

            let p =
                index + 5;

            while (
                /\s/.test(
                    s[p] || ""
                )
            ) {
                p++;
            }

            if (
                s[p] !== "{"
            ) {
                from = p;
                continue;
            }

            const group =
                readBraceGroup(
                    s,
                    p
                );

            if (!group) {
                from = p;
                continue;
            }

            const replacement =
                "sqrt(" +
                group.value +
                ")";

            s =
                s.slice(
                    0,
                    index
                ) +
                replacement +
                s.slice(
                    group.end + 1
                );

            from =
                index +
                replacement.length;
        }

        return s;
    }

    function latexToPlain(
        input
    ) {
        let s =
            String(
                input || ""
            )
                .normalize("NFC")
                .replace(
                    /[\u200B-\u200D\uFEFF]/g,
                    ""
                );

        s = s
            .replace(
                /\$\$/g,
                ""
            )
            .replace(
                /\$/g,
                ""
            )
            .replace(
                /\\\(/g,
                ""
            )
            .replace(
                /\\\)/g,
                ""
            )
            .replace(
                /\\\[/g,
                ""
            )
            .replace(
                /\\\]/g,
                ""
            );

        s =
            replaceFracCommands(
                s
            );

        s =
            replaceSqrtCommands(
                s
            );

        for (
            const cmd
            of [
                "text",
                "textrm",
                "mathrm",
                "mathbf",
                "mathit",
                "operatorname",
                "overline",
                "underline"
            ]
        ) {
            s =
                replaceOneArgCommand(
                    s,
                    cmd,
                    x => x
                );
        }

        s =
            replaceOneArgCommand(
                s,
                "mathbb",
                x => {
                    const map = {
                        R: "ℝ",
                        Z: "ℤ",
                        N: "ℕ",
                        Q: "ℚ",
                        C: "ℂ"
                    };

                    return (
                        map[
                            x.trim()
                        ] ||
                        x
                    );
                }
            );

        s = s.replace(
            /\\(?:left|right|Bigg|bigg|Big|big)/g,
            ""
        );

        s = s
            .replace(
                /\\sin\b/g,
                "sin"
            )
            .replace(
                /\\cos\b/g,
                "cos"
            )
            .replace(
                /\\tan\b/g,
                "tan"
            )
            .replace(
                /\\cot\b/g,
                "cot"
            )
            .replace(
                /\\sec\b/g,
                "sec"
            )
            .replace(
                /\\csc\b/g,
                "csc"
            )
            .replace(
                /\\log\b/g,
                "log"
            )
            .replace(
                /\\ln\b/g,
                "ln"
            );

        s = s
            .replace(
                /\\pi\b/g,
                "π"
            )
            .replace(
                /\\theta\b/g,
                "θ"
            )
            .replace(
                /\\alpha\b/g,
                "α"
            )
            .replace(
                /\\beta\b/g,
                "β"
            )
            .replace(
                /\\gamma\b/g,
                "γ"
            )
            .replace(
                /\\delta\b/g,
                "δ"
            );

        s = s
            .replace(
                /\\infty\b/g,
                "∞"
            )
            .replace(
                /\\setminus\b/g,
                "\\"
            )
            .replace(
                /\\cup\b/g,
                "∪"
            )
            .replace(
                /\\cap\b/g,
                "∩"
            )
            .replace(
                /\\notin\b/g,
                "∉"
            )
            .replace(
                /\\in\b/g,
                "∈"
            )
            .replace(
                /\\neq\b/g,
                "≠"
            )
            .replace(
                /\\leq?\b/g,
                "≤"
            )
            .replace(
                /\\geq?\b/g,
                "≥"
            )
            .replace(
                /\\pm\b/g,
                "±"
            )
            .replace(
                /\\cdot\b/g,
                "*"
            )
            .replace(
                /\\times\b/g,
                "*"
            )
            .replace(
                /\\div\b/g,
                "/"
            );

        s = s
            .replace(
                /\^\{([^{}]+)\}/g,
                "^$1"
            )
            .replace(
                /_\{([^{}]+)\}/g,
                "_$1"
            );

        s = s
            .replace(
                /\\[,;!:]/g,
                ""
            )
            .replace(
                /\\quad/g,
                " "
            )
            .replace(
                /\\qquad/g,
                " "
            );

        s =
            s.replace(
                /[{}]/g,
                ""
            );

        s = s
            .replace(
                /[−–—]/g,
                "-"
            )
            .replace(
                /×/g,
                "*"
            )
            .replace(
                /÷/g,
                "/"
            )
            .replace(
                /·/g,
                "*"
            );

        s = s.replace(
            /\(([-+]?[\wπθαβγδ∞]+)\)\/\(([-+]?[\wπθαβγδ∞]+)\)/g,
            "$1/$2"
        );

        return s
            .replace(
                /\s+/g,
                " "
            )
            .trim();
    }

    function mathNorm(
        input
    ) {
        return latexToPlain(
            input
        )
            .toLowerCase()
            .replace(
                /\u00a0/g,
                ""
            )
            .replace(
                /\s+/g,
                ""
            )
            .replace(
                /[。．]/g,
                "."
            )
            .replace(
                /，/g,
                ","
            )
            .replace(
                /；/g,
                ";"
            )
            .replace(
                /\.$/,
                ""
            )
            .trim();
    }

    function mathLooseNorm(
        input
    ) {
        return mathNorm(
            input
        )
            .replace(
                /\//g,
                ""
            )
            .replace(
                /\^/g,
                ""
            )
            .replace(
                /_/g,
                ""
            )
            .replace(
                /[()[\]{}]/g,
                ""
            );
    }

    function extractMathSignature(
        input
    ) {
        const plain =
            latexToPlain(
                input
            );

        let match =
            plain.match(
                /\by\s*=\s*(\|?\s*(?:sin|cos|tan|cot|sec|csc)\s*\(?\s*[a-z0-9πθ]+\s*\)?\s*\|?)/i
            );

        if (match) {
            return mathNorm(
                "y=" +
                match[1]
            );
        }

        match =
            plain.match(
                /\bf\s*\(\s*x\s*\)\s*=\s*([^,.;]+)/i
            );

        if (match) {
            return mathNorm(
                "f(x)=" +
                match[1]
            );
        }

        return "";
    }

    function extractKasExpression(
        input
    ) {
        let s =
            latexToPlain(
                input
            );

        const yMatch =
            s.match(
                /\by\s*=\s*(.+?)(?=\s+là\b|\s+với\b|[.;]|$)/i
            );

        if (yMatch) {
            s =
                yMatch[1];
        }

        s = s
            .replace(
                /π/g,
                "pi"
            )
            .replace(
                /∞/g,
                "infinity"
            )
            .replace(
                /\s+/g,
                ""
            );

        if (
            /[;∪∩∈]/.test(
                s
            )
        ) {
            return "";
        }

        return s;
    }

    function kasParse(
        input
    ) {
        if (
            !window.KAS ||
            typeof window.KAS.parse !==
                "function"
        ) {
            return null;
        }

        const src =
            extractKasExpression(
                input
            );

        if (!src)
            return null;

        try {
            const parsed =
                window.KAS.parse(
                    src
                );

            return (
                parsed?.expr ||
                parsed ||
                null
            );

        } catch {
            return null;
        }
    }

    function kasEqual(
        a,
        b
    ) {
        if (
            !window.KAS ||
            typeof window.KAS.compare !==
                "function"
        ) {
            return false;
        }

        try {
            const A =
                kasParse(
                    a
                );

            const B =
                kasParse(
                    b
                );

            if (
                !A ||
                !B
            ) {
                return false;
            }

            const result =
                window.KAS.compare(
                    A,
                    B
                );

            return (
                result === true ||
                result?.equal === true
            );

        } catch {
            return false;
        }
    }

    function answersEquivalent(
        a,
        b
    ) {
        if (
            norm(a) ===
            norm(b)
        ) {
            return true;
        }

        const A =
            mathNorm(
                a
            );

        const B =
            mathNorm(
                b
            );

        if (
            A &&
            B &&
            A === B
        ) {
            return true;
        }

        const sigA =
            extractMathSignature(
                a
            );

        const sigB =
            extractMathSignature(
                b
            );

        if (
            sigA &&
            sigB &&
            sigA === sigB
        ) {
            return true;
        }

        const looseA =
            mathLooseNorm(
                a
            );

        const looseB =
            mathLooseNorm(
                b
            );

        if (
            looseA &&
            looseB &&
            looseA === looseB
        ) {
            return true;
        }

        return kasEqual(
            a,
            b
        );
    }

    // ============================================================
    // BASE64 + XOR
    // ============================================================

    function decryptOLM(
        base64
    ) {
        const binary =
            atob(
                base64
            );

        const key =
            new TextEncoder()
                .encode(
                    XOR_KEY
                );

        const output =
            new Uint8Array(
                binary.length
            );

        for (
            let i = 0;
            i < binary.length;
            i++
        ) {
            output[i] =
                binary.charCodeAt(
                    i
                ) ^
                key[
                    i %
                    key.length
                ];
        }

        return new TextDecoder(
            "utf-8"
        ).decode(
            output
        );
    }

    // ============================================================
    // API JSON PARSER
    // ============================================================

    function getText(
        node
    ) {
        if (!node)
            return "";

        if (
            typeof node.text ===
                "string" &&
            node.text.trim()
        ) {
            return node.text.trim();
        }

        if (
            Array.isArray(
                node.children
            )
        ) {
            return node.children
                .map(
                    getText
                )
                .filter(
                    Boolean
                )
                .join(
                    " "
                )
                .trim();
        }

        return "";
    }

    function findQuiz(
        node
    ) {
        if (
            !node ||
            typeof node !==
                "object"
        ) {
            return null;
        }

        if (
            node.name ===
                "quiz_list" ||
            node.type ===
                "olm-list"
        ) {
            return node;
        }

        if (
            Array.isArray(
                node.children
            )
        ) {
            for (
                const child
                of node.children
            ) {
                const found =
                    findQuiz(
                        child
                    );

                if (found)
                    return found;
            }
        }

        for (
            const value
            of Object.values(
                node
            )
        ) {
            if (
                value &&
                typeof value ===
                    "object" &&
                !Array.isArray(
                    value
                )
            ) {
                const found =
                    findQuiz(
                        value
                    );

                if (found)
                    return found;
            }
        }

        return null;
    }

    function parseQuestion(
        item
    ) {
        if (
            !item ||
            !item.json_content
        ) {
            throw new Error(
                "Không có json_content"
            );
        }

        const decoded =
            JSON.parse(
                decryptOLM(
                    item.json_content
                )
            );

        const quiz =
            findQuiz(
                decoded
            );

        if (!quiz) {
            throw new Error(
                "Không tìm thấy quiz_list"
            );
        }

        const options =
            (
                quiz.children ||
                []
            )
                .map(
                    (
                        option,
                        index
                    ) => ({
                        index,

                        text:
                            getText(
                                option
                            ),

                        correct:
                            option.correct ===
                            true,

                        rawNode:
                            option
                    })
                );

        const correct =
            options.filter(
                option =>
                    option.correct
            );

        let prompt = "";

        try {
            const root =
                decoded?.root;

            if (
                Array.isArray(
                    root?.children
                )
            ) {
                prompt =
                    getText(
                        root.children[0]
                    );
            }

        } catch {}

        const apiId =
            item.id ??
            item.question_id ??
            null;

        const mongoId =
            item._id ??
            null;

        return {
            id:
                apiId ??
                mongoId,

            apiId,

            mongoId,

            title:
                item.title ||
                "",

            prompt:
                prompt ||
                item.title ||
                "",

            options,

            correct,

            raw:
                item,

            decoded
        };
    }

    // ============================================================
    // QUESTION BANK
    // ============================================================

    function rebuildQuestionMap() {
        QUESTION_BY_ID =
            new Map();

        for (
            const q
            of QUESTION_BANK
        ) {
            const ids = [
                q.id,
                q.apiId,
                q.mongoId,
                q.raw?.id,
                q.raw?._id
            ];

            for (
                const rawId
                of ids
            ) {
                const id =
                    toId(
                        rawId
                    );

                if (id) {
                    QUESTION_BY_ID.set(
                        id,
                        q
                    );
                }
            }
        }
    }

    // ============================================================
    // SELECT-TEXT API RECORDS (q_type=11)
    // ============================================================

    function selectTextNormalized(value) {
        return norm(value)
            .replace(
                /[^\p{L}\p{N}]+/gu,
                " "
            )
            .replace(/\s+/g, " ")
            .trim();
    }

    function parseSelectTextQuestion(item, apiPosition) {
        if (
            !item ||
            !item.json_content ||
            Number(item.q_type) !== 11
        ) {
            return null;
        }

        // Uses the SAME authorized API payload and XOR decoder as v1.5.1.
        const decoded = JSON.parse(
            decryptOLM(item.json_content)
        );

        const blanks = [];
        const anchors = [];
        let invalid = false;

        function traverse(node, depth = 0) {
            if (!node || depth > 75) {
                return;
            }

            if (Array.isArray(node)) {
                for (const child of node) {
                    traverse(child, depth + 1);
                }
                return;
            }

            if (typeof node !== "object") {
                return;
            }

            // Capture nearby question text as a proof that the active DOM
            // corresponds to this API record, not another question in memory.
            if (
                node.type === "paragraph" &&
                Array.isArray(node.children)
            ) {
                for (let i = 0; i < node.children.length; i++) {
                    const child = node.children[i];
                    if (
                        child?.type !== "olm-input-text" ||
                        child?.name !== "selecttext"
                    ) {
                        continue;
                    }

                    const preceding = node.children
                        .slice(0, i)
                        .reverse()
                        .find(x =>
                            typeof x?.text === "string" &&
                            selectTextNormalized(x.text).length >= 10
                        );

                    if (preceding) {
                        anchors.push(
                            selectTextNormalized(preceding.text)
                        );
                    }
                }
            }

            if (
                node.type === "olm-input-text" &&
                node.name === "selecttext"
            ) {
                const original =
                    typeof node.content === "string"
                        ? node.content
                        : Array.isArray(node.children)
                            ? node.children
                                .map(x => x?.text || "")
                                .join("")
                            : "";

                const choices = original
                    .split("||")
                    .map(x => String(x).trim());

                const unique = new Set(
                    choices.map(selectTextNormalized)
                );

                if (
                    choices.length < 2 ||
                    choices.some(x => !x) ||
                    unique.size !== choices.length
                ) {
                    invalid = true;
                    return;
                }

                // In this authored format, the first original alternative
                // is the intended answer; shuffleOrder applies afterward.
                blanks.push({
                    blankIndex: blanks.length,
                    answer: choices[0],
                    originalIndex: 0,
                    choices
                });
                return;
            }

            if (Array.isArray(node.children)) {
                traverse(node.children, depth + 1);
            }

            if (node.root) {
                traverse(node.root, depth + 1);
            }
        }

        traverse(decoded);

        if (invalid || !blanks.length) {
            return null;
        }

        const id = toId(item.id ?? item._id);
        if (!id) {
            return null;
        }

        return {
            id,
            apiId: toId(item.id),
            mongoId: toId(item._id),
            title: String(item.title || ""),
            apiPosition,
            blanks,
            anchors: [...new Set(anchors)].filter(Boolean)
        };
    }

    function registerSelectTextQuestion(record, byId, byIndex) {
        if (!record) {
            return;
        }

        for (
            const rawId of [
                record.id,
                record.apiId,
                record.mongoId
            ]
        ) {
            const id = toId(rawId);
            if (id) {
                byId.set(id, record);
            }
        }

        byIndex.set(record.apiPosition, record);
    }

    // ============================================================
    // SORT-LIST API RECORDS (q_type=5)
    // ============================================================

    // Keep meaningful punctuation (especially operators and equations).
    // Removing punctuation would turn distinct choices into the same text.
    function sortListNormalized(value) {
        return norm(value);
    }

    // Rich-text content can be split into several adjacent API text nodes.
    // The general getText() inserts spaces BETWEEN nodes, which is useful
    // for prose but wrong for chemical indexes: H + sub(2) + SO + sub(4).
    // Only sort-list uses this alternate reading; old handlers are untouched.
    function sortListJoinedRichText(node, depth = 0) {
        if (!node || depth > 80) {
            return "";
        }

        if (Array.isArray(node)) {
            return node.map(child =>
                sortListJoinedRichText(child, depth + 1)
            ).join("");
        }

        if (typeof node !== "object") {
            return "";
        }

        // Preserve the original leading / trailing whitespace INSIDE leaves.
        // Unlike getText(), trimming each span would remove word boundaries.
        if (typeof node.text === "string") {
            return node.text;
        }

        if (Array.isArray(node.children)) {
            return node.children.map(child =>
                sortListJoinedRichText(child, depth + 1)
            ).join("");
        }

        return "";
    }

    // Last-resort comparison for formatting-only differences. Keep digits,
    // operators, signs, punctuation and symbols: H2SO4 must NOT equal H2SO3.
    // NFKC converts 2/4 written as subscript characters to ordinary digits.
    // This key is used ONLY when exact matching fails, and only if every
    // label in the list still has a unique key.
    function sortListFormattedKey(value) {
        return String(value ?? "")
            .normalize("NFKC")
            .replace(/[\u200B-\u200D\uFEFF]/g, "")
            .replace(/&nbsp;|&#160;|&#x0*a0;/gi, " ")
            .replace(/<\/?(?:sub|sup)\s*>/gi, "")
            .replace(/_\{([0-9]+)\}/g, "$1")
            .replace(/_([0-9]+)/g, "$1")
            .replace(/\\mathrm\{([A-Za-z0-9()]+)\}/g, "$1")
            .replace(/\s+/g, "")
            .toLowerCase();
    }

    // Match one FULL set of labels, never a fuzzy individual substring.
    // Returning a concrete normalization mode keeps every subsequent
    // arrow-swap verification consistent with the initial API match.
    function sortListMatchMode(record, exactVisible, compactVisible) {
        const variants = [
            {
                name: "exact-original",
                actual: exactVisible,
                expected: record.normalized,
                normalize: sortListNormalized,
                priority: 4
            },
            {
                name: "exact-rich-joined",
                actual: exactVisible,
                expected: record.normalizedJoined,
                normalize: sortListNormalized,
                priority: 3
            },
            {
                name: "formatted-rich-joined",
                actual: compactVisible,
                expected: record.formattedJoined,
                normalize: sortListFormattedKey,
                priority: 2
            },
            {
                name: "formatted-original",
                actual: compactVisible,
                expected: record.formattedOriginal,
                normalize: sortListFormattedKey,
                priority: 1
            }
        ];

        for (const variant of variants) {
            if (
                !Array.isArray(variant.expected) ||
                variant.expected.some(key => !key) ||
                new Set(variant.expected).size !== variant.expected.length ||
                !sameSortListSet(variant.actual, variant.expected)
            ) {
                continue;
            }

            return variant;
        }

        return null;
    }

    function parseSortListQuestion(item, apiPosition) {
        if (
            !item ||
            !item.json_content ||
            Number(item.q_type) !== 5
        ) {
            return null;
        }

        const decoded = JSON.parse(
            decryptOLM(item.json_content)
        );
        const foundLists = [];

        function traverse(node, depth = 0) {
            if (!node || depth > 80) {
                return;
            }

            if (Array.isArray(node)) {
                for (const child of node) {
                    traverse(child, depth + 1);
                }
                return;
            }

            if (typeof node !== "object") {
                return;
            }

            if (
                node.type === "olm-list" &&
                node.name === "sort-list"
            ) {
                foundLists.push(node);
                return;
            }

            if (node.root) {
                traverse(node.root, depth + 1);
            }

            if (Array.isArray(node.children)) {
                traverse(node.children, depth + 1);
            }
        }

        traverse(decoded);

        // This version targets the user-verified single-sort-list layout.
        // Multiple lists in one question need separate identity mapping.
        if (foundLists.length !== 1) {
            return null;
        }

        const list = foundLists[0];
        if (!Array.isArray(list.children) || list.children.length < 2) {
            return null;
        }

        if (list.children.some(node => node?.type !== "olm-list-item")) {
            return null;
        }

        // The authored order in q_type=5 matched OLM's graded answer.
        // The visible list starts shuffled and must be compared by text.
        const orderedItems = list.children.map(node =>
            String(getText(node) || "").trim()
        );
        const normalized = orderedItems.map(sortListNormalized);

        // Additional views are stored alongside the original, not instead
        // of it. Prose questions keep the exact v1.5.3 matching path.
        const joinedItems = list.children.map(node =>
            sortListJoinedRichText(node).trim()
        );
        const normalizedJoined = joinedItems.map(sortListNormalized);
        const formattedOriginal = orderedItems.map(sortListFormattedKey);
        const formattedJoined = joinedItems.map(sortListFormattedKey);

        // Duplicated or blank labels cannot be matched unambiguously.
        if (
            normalized.some(x => !x) ||
            new Set(normalized).size !== normalized.length
        ) {
            return null;
        }

        const id = toId(item.id ?? item._id);
        if (!id) {
            return null;
        }

        return {
            id,
            apiId: toId(item.id),
            mongoId: toId(item._id),
            title: String(item.title || ""),
            apiPosition,
            orderedItems,
            normalized,
            joinedItems,
            normalizedJoined,
            formattedOriginal,
            formattedJoined,
            count: normalized.length
        };
    }

    function registerSortListQuestion(record, byId, byIndex) {
        if (!record) {
            return;
        }

        for (const rawId of [
            record.id,
            record.apiId,
            record.mongoId
        ]) {
            const id = toId(rawId);
            if (id) {
                byId.set(id, record);
            }
        }

        byIndex.set(record.apiPosition, record);
    }

    function loadQuestionData(
        data
    ) {
        let list =
            null;

        if (
            Array.isArray(
                data
            )
        ) {
            list =
                data;

        } else if (
            Array.isArray(
                data?.data
            )
        ) {
            list =
                data.data;

        } else if (
            Array.isArray(
                data?.result
            )
        ) {
            list =
                data.result;
        }

        if (!list)
            return;

        QUESTION_TOTAL_HINT =
            Math.max(
                QUESTION_TOTAL_HINT,
                list.length
            );

        const parsed =
            [];

        const selectById = new Map();
        const selectByIndex = new Map();
        const sortById = new Map();
        const sortByIndex = new Map();
        let apiPosition = 0;

        for (
            const item
            of list
        ) {
            const currentPosition = apiPosition++;

            if (
                Number(item?.q_type) === 11 &&
                item?.json_content
            ) {
                try {
                    const selectQuestion =
                        parseSelectTextQuestion(
                            item,
                            currentPosition
                        );

                    registerSelectTextQuestion(
                        selectQuestion,
                        selectById,
                        selectByIndex
                    );
                } catch (selectError) {
                    warn(
                        "select-text API parse:",
                        item?.title,
                        selectError?.message || selectError
                    );
                }
            }
            if (
                Number(item?.q_type) === 5 &&
                item?.json_content
            ) {
                try {
                    const sortQuestion =
                        parseSortListQuestion(
                            item,
                            currentPosition
                        );

                    registerSortListQuestion(
                        sortQuestion,
                        sortById,
                        sortByIndex
                    );
                } catch (sortError) {
                    warn(
                        "sort-list API parse:",
                        item?.title,
                        sortError?.message || sortError
                    );
                }
            }

            if (
                !item?.json_content
            ) {
                continue;
            }

            try {
                const q =
                    parseQuestion(
                        item
                    );

                if (
                    q.options.length &&
                    q.correct.length
                ) {
                    parsed.push(
                        q
                    );
                }

            } catch (e) {
                if (
                    CONFIG.debug
                ) {
                    log(
                        "Bỏ qua API item chưa thuộc single-choice:",
                        item?.title,
                        e?.message ||
                        e
                    );
                }
            }
        }

        // Always refresh the select-text index when a new complete question
        // response arrives, including responses with no select-text records.
        SELECT_TEXT_BANK = selectById;
        SELECT_TEXT_BY_INDEX = selectByIndex;
        SELECT_TEXT_LAST_LOAD_SIZE = list.length;

        // Clear stale ordering records when an entirely new API set loads.
        SORT_LIST_BANK = sortById;
        SORT_LIST_BY_INDEX = sortByIndex;
        SORT_LIST_LAST_LOAD_SIZE = list.length;

        if (sortByIndex.size) {
            log(
                "SORT-LIST API: đã nạp",
                sortByIndex.size,
                "câu sắp xếp"
            );
        }

        if (selectByIndex.size) {
            log(
                "SELECT-TEXT API: đã nạp",
                selectByIndex.size,
                "câu danh sách thả xuống"
            );
        }

        if (
            !parsed.length
        ) {
            return;
        }

        QUESTION_BANK =
            parsed;

        rebuildQuestionMap();

        lastProcessedKey =
            null;

        log(
            `Đã nạp ${QUESTION_BANK.length} câu single-choice`
        );

        console.table(
            QUESTION_BANK.map(
                (
                    q,
                    i
                ) => ({
                    stt:
                        i + 1,

                    api_id:
                        q.apiId,

                    mongo_id:
                        q.mongoId,

                    title:
                        q.title,

                    correct_index:
                        q.correct
                            .map(
                                x =>
                                    x.index
                            )
                            .join(
                                ","
                            ),

                    answer:
                        q.correct
                            .map(
                                x =>
                                    x.text
                            )
                            .join(
                                " | "
                            )
                })
            )
        );
    }

    // ============================================================
    // NETWORK INTERCEPT
    // ============================================================

    function isQuestionURL(
        url
    ) {
        return String(
            url ||
            ""
        ).includes(
            QUESTION_API
        );
    }

    const nativeFetch =
        window.fetch;

    if (
        nativeFetch
    ) {
        window.fetch =
            async function (
                ...args
            ) {
                const response =
                    await nativeFetch
                        .apply(
                            this,
                            args
                        );

                try {
                    const request =
                        args[0];

                    const url =
                        typeof request ===
                        "string"

                            ? request

                            : (
                                request?.url ||
                                response.url
                            );

                    if (
                        isQuestionURL(
                            url
                        )
                    ) {
                        response
                            .clone()
                            .json()
                            .then(
                                loadQuestionData
                            )
                            .catch(
                                () => {}
                            );
                    }

                } catch {}

                return response;
            };
    }

    const nativeOpen =
        XMLHttpRequest
            .prototype
            .open;

    const nativeSend =
        XMLHttpRequest
            .prototype
            .send;

    XMLHttpRequest
        .prototype
        .open =
        function (
            method,
            url,
            ...rest
        ) {
            this.__olmAutoURL =
                String(
                    url ||
                    ""
                );

            return nativeOpen.call(
                this,
                method,
                url,
                ...rest
            );
        };

    XMLHttpRequest
        .prototype
        .send =
        function (
            ...args
        ) {
            if (
                isQuestionURL(
                    this.__olmAutoURL
                )
            ) {
                this.addEventListener(
                    "loadend",
                    () => {
                        try {
                            let data =
                                null;

                            if (
                                this.responseType ===
                                    "" ||
                                this.responseType ===
                                    "text"
                            ) {
                                const text =
                                    this.responseText;

                                try {
                                    data =
                                        JSON.parse(
                                            text
                                        );

                                } catch {
                                    data =
                                        text;
                                }

                            } else if (
                                this.responseType ===
                                "json"
                            ) {
                                data =
                                    this.response;

                            } else {
                                data =
                                    this.response;
                            }

                            if (
                                typeof data ===
                                "string"
                            ) {
                                try {
                                    data =
                                        JSON.parse(
                                            data
                                        );

                                } catch {}
                            }

                            loadQuestionData(
                                data
                            );

                        } catch (e) {
                            warn(
                                "XHR parse:",
                                e
                            );
                        }
                    },

                    {
                        once:
                            true
                    }
                );
            }

            return nativeSend.apply(
                this,
                args
            );
        };

    // ============================================================
    // DEEP SHADOW DOM
    // ============================================================

    function deepQueryAll(
        selector,
        root = document,
        results = []
    ) {
        if (
            !root ||
            !root.querySelectorAll
        ) {
            return results;
        }

        try {
            results.push(
                ...root.querySelectorAll(
                    selector
                )
            );

            const all =
                root.querySelectorAll(
                    "*"
                );

            for (
                const el
                of all
            ) {
                if (
                    el.shadowRoot
                ) {
                    deepQueryAll(
                        selector,
                        el.shadowRoot,
                        results
                    );
                }
            }

        } catch {}

        return [
            ...new Set(
                results
            )
        ];
    }

    function deepElements(
        root = document,
        out = []
    ) {
        if (
            !root?.querySelectorAll
        ) {
            return out;
        }

        let list =
            [];

        try {
            list = [
                ...root.querySelectorAll(
                    "*"
                )
            ];

        } catch {}

        for (
            const el
            of list
        ) {
            out.push(
                el
            );

            try {
                if (
                    el.shadowRoot
                ) {
                    deepElements(
                        el.shadowRoot,
                        out
                    );
                }

            } catch {}
        }

        return out;
    }

    // ============================================================
    // SHARED QUESTION ID
    // ============================================================

    function getHostQuestionIds(
        host
    ) {
        if (!host)
            return [];

        const values = [
            host?.jsonQuestion?.id,
            host?.jsonQuestion?._id,
            host?.jsonQuestion?.question_id,
            host?.question?.id,
            host?.currentQuestion?.id,
            host?.questionId
        ];

        return uniqueStrings(
            values
                .map(
                    toId
                )
                .filter(
                    Boolean
                )
        );
    }

    function getHostPrimaryId(
        host
    ) {
        return (
            getHostQuestionIds(
                host
            )[0] ||
            ""
        );
    }

    function findQuestionByHostId(
        host
    ) {
        const ids =
            getHostQuestionIds(
                host
            );

        for (
            const id
            of ids
        ) {
            const q =
                QUESTION_BY_ID.get(
                    id
                );

            if (q) {
                return {
                    q,
                    id
                };
            }
        }

        return null;
    }

    // ============================================================
    // REAL CLICK
    // ============================================================

    async function realClickElement(
        el
    ) {
        if (!el)
            return false;

        try {
            el.scrollIntoView({
                block:
                    "center",

                inline:
                    "center"
            });

        } catch {}

        await sleep(
            60
        );

        let rect =
            null;

        try {
            rect =
                el.getBoundingClientRect();

        } catch {}

        const base = {
            bubbles:
                true,

            cancelable:
                true,

            composed:
                true,

            view:
                window,

            button:
                0,

            clientX:
                rect
                    ? rect.left +
                      rect.width / 2
                    : 0,

            clientY:
                rect
                    ? rect.top +
                      rect.height / 2
                    : 0
        };

        try {
            if (
                typeof PointerEvent !==
                "undefined"
            ) {
                el.dispatchEvent(
                    new PointerEvent(
                        "pointerdown",
                        {
                            ...base,

                            buttons:
                                1,

                            pointerId:
                                1,

                            pointerType:
                                "touch",

                            isPrimary:
                                true
                        }
                    )
                );
            }

            el.dispatchEvent(
                new MouseEvent(
                    "mousedown",
                    {
                        ...base,

                        buttons:
                            1
                    }
                )
            );

            await sleep(
                50
            );

            if (
                typeof PointerEvent !==
                "undefined"
            ) {
                el.dispatchEvent(
                    new PointerEvent(
                        "pointerup",
                        {
                            ...base,

                            buttons:
                                0,

                            pointerId:
                                1,

                            pointerType:
                                "touch",

                            isPrimary:
                                true
                        }
                    )
                );
            }

            el.dispatchEvent(
                new MouseEvent(
                    "mouseup",
                    {
                        ...base,

                        buttons:
                            0
                    }
                )
            );

            el.dispatchEvent(
                new MouseEvent(
                    "click",
                    {
                        ...base,

                        buttons:
                            0
                    }
                )
            );

            return true;

        } catch (e) {
            try {
                el.click();

                return true;

            } catch {
                error(
                    "Click lỗi:",
                    e
                );

                return false;
            }
        }
    }

    // ============================================================
    // CHECK ANSWER BUTTON - SHARED
    // ============================================================

    function findCheckButton(
        host
    ) {
        const localRoot =
            host?.shadowRoot ||
            host?.renderRoot ||
            null;

        if (
            localRoot?.querySelectorAll
        ) {
            let btn =
                deepQueryAll(
                    "#btn-done",
                    localRoot
                ).find(
                    isVisible
                );

            if (btn)
                return btn;

            const candidates =
                deepQueryAll(
                    "button, [role='button'], a",
                    localRoot
                ).filter(
                    isVisible
                );

            btn =
                candidates.find(
                    el => {
                        const text =
                            norm(
                                el.innerText ||
                                el.textContent
                            );

                        return (
                            text ===
                                "kiểm tra đáp án" ||

                            text.includes(
                                "kiểm tra đáp án"
                            )
                        );
                    }
                );

            if (btn)
                return btn;
        }

        let btn =
            deepQueryAll(
                "#btn-done"
            ).find(
                isVisible
            );

        if (btn)
            return btn;

        const candidates =
            deepQueryAll(
                "button, [role='button'], a"
            ).filter(
                isVisible
            );

        btn =
            candidates.find(
                el => {
                    const text =
                        norm(
                            el.innerText ||
                            el.textContent
                        );

                    return (
                        text ===
                            "kiểm tra đáp án" ||

                        text.includes(
                            "kiểm tra đáp án"
                        )
                    );
                }
            );

        return (
            btn ||
            null
        );
    }

    async function clickCheckAnswer(
        host
    ) {
        const btn =
            findCheckButton(
                host
            );

        if (!btn) {
            error(
                "Không tìm thấy nút Kiểm tra đáp án"
            );

            return false;
        }

        await sleep(
            CONFIG.beforeCheckMs
        );

        log(
            "Bấm Kiểm tra đáp án"
        );

        return await realClickElement(
            btn
        );
    }

    // ============================================================
    // HANDLER 1 - SINGLE CHOICE
    // ============================================================

    function getQuizHosts() {
        return deepQueryAll(
            "type-quiz-x-mobile"
        ).filter(
            host =>
                !!host.shadowRoot
        );
    }

    function getHostOptions(
        host
    ) {
        if (
            !host?.shadowRoot
        ) {
            return [];
        }

        return deepQueryAll(
            ".qselect",
            host.shadowRoot
        ).filter(
            isVisible
        );
    }

    function getActiveQuizHost() {
        const hosts =
            getQuizHosts();

        if (
            !hosts.length
        ) {
            return null;
        }

        const ranked =
            hosts
                .map(
                    host => {
                        const options =
                            getHostOptions(
                                host
                            );

                        let visibleScore =
                            0;

                        try {
                            const rect =
                                host
                                    .getBoundingClientRect();

                            if (
                                rect.width >
                                    0 &&
                                rect.height >
                                    0
                            ) {
                                visibleScore =
                                    100;
                            }

                        } catch {}

                        return {
                            host,

                            score:
                                (
                                    options.length >
                                    0
                                        ? 1000
                                        : 0
                                ) +
                                visibleScore +
                                options.length
                        };
                    }
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        return (
            ranked[0]?.host ||
            null
        );
    }

    function getVisibleOptions(
        host =
            getActiveQuizHost()
    ) {
        if (host) {
            const scoped =
                getHostOptions(
                    host
                );

            if (
                scoped.length
            ) {
                return scoped;
            }
        }

        return deepQueryAll(
            ".qselect"
        ).filter(
            isVisible
        );
    }

    function getOptionCandidates(
        el
    ) {
        if (!el)
            return [];

        const list = [
            el.innerText || "",
            el.textContent || "",
            el.getAttribute?.(
                "aria-label"
            ) || "",
            el.getAttribute?.(
                "data-tex"
            ) || "",
            el.getAttribute?.(
                "data-latex"
            ) || ""
        ];

        try {
            const annotations =
                el.querySelectorAll(
                    'annotation[encoding="application/x-tex"], annotation[encoding="application/x-latex"]'
                );

            for (
                const node
                of annotations
            ) {
                list.push(
                    node.textContent ||
                    ""
                );
            }

        } catch {}

        try {
            const special =
                el.querySelectorAll(
                    "[data-tex], [data-latex], [aria-label], img[alt], math[alttext]"
                );

            for (
                const node
                of special
            ) {
                list.push(
                    node.getAttribute?.(
                        "data-tex"
                    ) ||
                    ""
                );

                list.push(
                    node.getAttribute?.(
                        "data-latex"
                    ) ||
                    ""
                );

                list.push(
                    node.getAttribute?.(
                        "aria-label"
                    ) ||
                    ""
                );

                list.push(
                    node.getAttribute?.(
                        "alt"
                    ) ||
                    ""
                );

                list.push(
                    node.getAttribute?.(
                        "alttext"
                    ) ||
                    ""
                );
            }

        } catch {}

        return uniqueStrings(
            list
        );
    }

    function getOptionText(
        el
    ) {
        return (
            getOptionCandidates(
                el
            )[0] ||
            ""
        );
    }

    function optionMatchesAnswer(
        el,
        answer
    ) {
        return getOptionCandidates(
            el
        ).some(
            text =>
                answersEquivalent(
                    text,
                    answer
                )
        );
    }

    function scoreQuestion(
        q,
        domOptions
    ) {
        const used =
            new Set();

        let score =
            0;

        for (
            const domEl
            of domOptions
        ) {
            let found =
                -1;

            for (
                let i = 0;
                i <
                    q.options.length;
                i++
            ) {
                if (
                    used.has(
                        i
                    )
                ) {
                    continue;
                }

                if (
                    optionMatchesAnswer(
                        domEl,
                        q.options[i].text
                    )
                ) {
                    found =
                        i;

                    break;
                }
            }

            if (
                found !==
                -1
            ) {
                used.add(
                    found
                );

                score++;
            }
        }

        return score;
    }

    function strictFallbackQuestion(
        domOptions
    ) {
        if (
            !CONFIG.strictTextFallback
        ) {
            return null;
        }

        const scored =
            QUESTION_BANK
                .map(
                    q => ({
                        q,

                        score:
                            scoreQuestion(
                                q,
                                domOptions
                            )
                    })
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        const best =
            scored[0];

        const second =
            scored[1];

        if (!best)
            return null;

        if (
            best.score !==
                domOptions.length
        ) {
            return null;
        }

        if (
            second &&
            second.score ===
                best.score
        ) {
            warn(
                "Fallback bị trùng nhiều câu -> bỏ qua để tránh click sai"
            );

            return null;
        }

        return best.q;
    }

    function getSingleChoiceContext() {
        if (
            !QUESTION_BANK.length
        ) {
            return null;
        }

        const host =
            getActiveQuizHost();

        if (!host)
            return null;

        const options =
            getVisibleOptions(
                host
            );

        if (
            options.length <
                2
        ) {
            return null;
        }

        const ids =
            getHostQuestionIds(
                host
            );

        if (
            ids.length
        ) {
            const found =
                findQuestionByHostId(
                    host
                );

            if (!found) {
                log(
                    "ID hiện tại chưa có trong QUESTION_BANK:",
                    ids
                );

                return null;
            }

            return {
                type:
                    "single-choice",

                host,

                options,

                q:
                    found.q,

                currentId:
                    found.id,

                method:
                    "id"
            };
        }

        const fallback =
            strictFallbackQuestion(
                options
            );

        if (!fallback)
            return null;

        return {
            type:
                "single-choice",

            host,

            options,

            q:
                fallback,

            currentId:
                toId(
                    fallback.apiId ||
                    fallback.id
                ),

            method:
                "text-fallback"
        };
    }

    function normalizeOrder(
        value,
        count
    ) {
        if (
            !Array.isArray(
                value
            )
        ) {
            return null;
        }

        const arr =
            value.map(
                Number
            );

        if (
            arr.length !==
                count
        ) {
            return null;
        }

        if (
            arr.some(
                x =>
                    !Number.isInteger(
                        x
                    )
            )
        ) {
            return null;
        }

        if (
            arr.some(
                x =>
                    x < 0 ||
                    x >= count
            )
        ) {
            return null;
        }

        if (
            new Set(
                arr
            ).size !==
            count
        ) {
            return null;
        }

        return arr;
    }

    function extractOrder(
        value,
        count
    ) {
        if (
            value === undefined ||
            value === null
        ) {
            return null;
        }

        const parsed =
            parseMaybeJSON(
                value
            );

        const direct =
            normalizeOrder(
                parsed,
                count
            );

        if (direct)
            return direct;

        if (
            parsed &&
            typeof parsed ===
                "object"
        ) {
            const fromOrder =
                normalizeOrder(
                    parsed.order,
                    count
                );

            if (fromOrder)
                return fromOrder;

            if (
                parsed.params !==
                undefined
            ) {
                const nested =
                    extractOrder(
                        parsed.params,
                        count
                    );

                if (nested)
                    return nested;
            }
        }

        return null;
    }

    function getShuffleOrder(
        host,
        count
    ) {
        if (
            !CONFIG.useShuffleOrder
        ) {
            return null;
        }

        const candidates = [
            host?.answerData?.params,
            host?.answerDataParams,
            host?.orderAnswerMix,
            host?.jsonQuestion
                ?.orderAnswerMix,
            host?.jsonQuestion
                ?.answerData
                ?.params
        ];

        for (
            const value
            of candidates
        ) {
            const order =
                extractOrder(
                    value,
                    count
                );

            if (order)
                return order;
        }

        return null;
    }

    function detectOrderMode(
        q,
        options,
        order
    ) {
        let domToApiScore =
            0;

        let apiToDomScore =
            0;

        for (
            let domPos = 0;
            domPos <
                options.length;
            domPos++
        ) {
            const apiIndex =
                order[
                    domPos
                ];

            const apiOption =
                q.options[
                    apiIndex
                ];

            if (
                apiOption &&
                optionMatchesAnswer(
                    options[
                        domPos
                    ],
                    apiOption.text
                )
            ) {
                domToApiScore++;
            }
        }

        for (
            let apiIndex = 0;
            apiIndex <
                q.options.length;
            apiIndex++
        ) {
            const domPos =
                order[
                    apiIndex
                ];

            const domOption =
                options[
                    domPos
                ];

            const apiOption =
                q.options[
                    apiIndex
                ];

            if (
                domOption &&
                apiOption &&
                optionMatchesAnswer(
                    domOption,
                    apiOption.text
                )
            ) {
                apiToDomScore++;
            }
        }

        const mode =
            apiToDomScore >
            domToApiScore

                ? "api-to-dom"

                : "dom-to-api";

        if (
            CONFIG.debug
        ) {
            log(
                "ORDER:",
                order,
                "MODE:",
                mode,
                {
                    domToApiScore,
                    apiToDomScore
                }
            );
        }

        return mode;
    }

    function apiIndexToDomPosition(
        apiIndex,
        order,
        mode
    ) {
        if (!order)
            return -1;

        if (
            mode ===
            "api-to-dom"
        ) {
            const pos =
                Number(
                    order[
                        apiIndex
                    ]
                );

            return Number.isInteger(
                pos
            )
                ? pos
                : -1;
        }

        return order.indexOf(
            apiIndex
        );
    }

    function resolveCorrectTargets(
        context
    ) {
        const {
            q,
            host
        } =
            context;

        const options =
            getVisibleOptions(
                host
            );

        if (
            !options.length
        ) {
            return null;
        }

        const order =
            getShuffleOrder(
                host,
                options.length
            );

        const result =
            [];

        if (
            order &&
            q.options.length ===
                options.length
        ) {
            const mode =
                detectOrderMode(
                    q,
                    options,
                    order
                );

            for (
                const correct
                of q.correct
            ) {
                const domPos =
                    apiIndexToDomPosition(
                        correct.index,
                        order,
                        mode
                    );

                if (
                    domPos < 0 ||
                    domPos >=
                        options.length
                ) {
                    return null;
                }

                result.push({
                    apiIndex:
                        correct.index,

                    domPos,

                    option:
                        options[
                            domPos
                        ],

                    apiText:
                        correct.text,

                    method:
                        "shuffle-order",

                    orderMode:
                        mode
                });
            }

            if (
                result.length ===
                q.correct.length
            ) {
                return result;
            }
        }

        const used =
            new Set();

        for (
            const correct
            of q.correct
        ) {
            let foundPos =
                -1;

            for (
                let i = 0;
                i <
                    options.length;
                i++
            ) {
                if (
                    used.has(
                        i
                    )
                ) {
                    continue;
                }

                if (
                    optionMatchesAnswer(
                        options[i],
                        correct.text
                    )
                ) {
                    foundPos =
                        i;

                    break;
                }
            }

            if (
                foundPos ===
                -1
            ) {
                return null;
            }

            used.add(
                foundPos
            );

            result.push({
                apiIndex:
                    correct.index,

                domPos:
                    foundPos,

                option:
                    options[
                        foundPos
                    ],

                apiText:
                    correct.text,

                method:
                    "text-math-fallback",

                orderMode:
                    null
            });
        }

        return result;
    }

    function isSelectedOption(
        el
    ) {
        if (!el)
            return false;

        return (
            el.classList
                ?.contains(
                    "qchecked"
                ) ||

            el.classList
                ?.contains(
                    "checked"
                ) ||

            el.getAttribute?.(
                "aria-checked"
            ) === "true" ||

            el.getAttribute?.(
                "aria-selected"
            ) === "true"
        );
    }

    async function selectCorrectAnswers(
        context
    ) {
        const targets =
            resolveCorrectTargets(
                context
            );

        if (
            !targets ||
            !targets.length
        ) {
            error(
                "Không xác định được vị trí đáp án đúng"
            );

            return false;
        }

        log(
            "TARGETS:",
            targets.map(
                x => ({
                    apiIndex:
                        x.apiIndex,

                    domPos:
                        x.domPos,

                    method:
                        x.method,

                    api:
                        x.apiText,

                    dom:
                        getOptionText(
                            x.option
                        )
                })
            )
        );

        for (
            const targetInfo
            of targets
        ) {
            const currentOptions =
                getVisibleOptions(
                    context.host
                );

            const target =
                currentOptions[
                    targetInfo.domPos
                ];

            if (!target) {
                error(
                    "Mất DOM option:",
                    targetInfo.domPos
                );

                return false;
            }

            if (
                isSelectedOption(
                    target
                )
            ) {
                continue;
            }

            const clicked =
                await realClickElement(
                    target
                );

            if (!clicked)
                return false;

            await sleep(
                CONFIG.afterSelectMs
            );

            const afterOptions =
                getVisibleOptions(
                    context.host
                );

            const afterTarget =
                afterOptions[
                    targetInfo.domPos
                ];

            if (
                !afterTarget ||
                !isSelectedOption(
                    afterTarget
                )
            ) {
                error(
                    "DOM chưa xác nhận đã chọn đáp án:",
                    targetInfo.domPos
                );

                return false;
            }
        }

        return true;
    }

    async function runSingleChoiceHandler(
        context
    ) {
        log(
            "HANDLER single-choice:",
            {
                id:
                    context.currentId,

                title:
                    context.q.title,

                method:
                    context.method
            }
        );

        const selected =
            await selectCorrectAnswers(
                context
            );

        if (!selected)
            return false;

        const checked =
            await clickCheckAnswer(
                context.host
            );

        if (!checked)
            return false;

        log(
            "PASS single-choice:",
            context.q.title ||
            context.q.prompt
        );

        return true;
    }

    // ============================================================
    // HANDLER 2 - TRUE / FALSE SAFE v1.5.0
    // ============================================================

    function boolFromAny(
        value
    ) {
        if (
            value === true ||
            value === false
        ) {
            return value;
        }

        if (
            value === 1 ||
            value === "1"
        ) {
            return true;
        }

        if (
            value === 0 ||
            value === "0"
        ) {
            return false;
        }

        const s =
            norm(
                value
            );

        if (
            [
                "true",
                "đ",
                "đúng",
                "dung"
            ].includes(
                s
            )
        ) {
            return true;
        }

        if (
            [
                "false",
                "s",
                "sai"
            ].includes(
                s
            )
        ) {
            return false;
        }

        return null;
    }

    function normalizeTrueFalseMap(
        raw
    ) {
        const parsed =
            parseMaybeJSON(
                raw
            );

        const entries = [];

        if (
            Array.isArray(
                parsed
            )
        ) {
            parsed.forEach(
                (
                    value,
                    index
                ) => {
                    const bool =
                        boolFromAny(
                            value
                        );

                    if (
                        bool !==
                        null
                    ) {
                        entries.push([
                            index,
                            bool
                        ]);
                    }
                }
            );

        } else if (
            parsed &&
            typeof parsed ===
                "object"
        ) {
            for (
                const [
                    key,
                    value
                ]
                of Object.entries(
                    parsed
                )
            ) {
                const bool =
                    boolFromAny(
                        value
                    );

                if (
                    bool ===
                    null
                ) {
                    continue;
                }

                const numeric =
                    Number(
                        key
                    );

                entries.push([
                    Number.isFinite(
                        numeric
                    )
                        ? numeric
                        : key,

                    bool
                ]);
            }
        }

        entries.sort(
            (
                a,
                b
            ) => {
                const A =
                    Number(
                        a[0]
                    );

                const B =
                    Number(
                        b[0]
                    );

                if (
                    Number.isFinite(
                        A
                    ) &&
                    Number.isFinite(
                        B
                    )
                ) {
                    return A - B;
                }

                return String(
                    a[0]
                ).localeCompare(
                    String(
                        b[0]
                    )
                );
            }
        );

        return entries;
    }

    function getTrueFalseAnswerEntries(
        host
    ) {
        const candidates = [
            host?.mapCorrectAnswer,
            host?.correctAnswerMap,
            host?.jsonQuestion
                ?.mapCorrectAnswer
        ];

        for (
            const candidate
            of candidates
        ) {
            const entries =
                normalizeTrueFalseMap(
                    candidate
                );

            if (
                entries.length
            ) {
                return entries;
            }
        }

        return [];
    }

    function getTrueFalseCorrectMap(
        host
    ) {
        const entries =
            getTrueFalseAnswerEntries(
                host
            );

        if (
            !entries.length
        ) {
            return null;
        }

        const map =
            new Map();

        for (
            const [
                key,
                value
            ]
            of entries
        ) {
            const index =
                Number(
                    key
                );

            if (
                !Number.isInteger(
                    index
                ) ||
                index < 0
            ) {
                return null;
            }

            map.set(
                index,
                value
            );
        }

        return map;
    }

    function getTrueFalseParamsCandidates(
        host
    ) {
        const out = [];

        const push = value => {
            value =
                parseMaybeJSON(
                    value
                );

            if (
                value &&
                typeof value ===
                    "object"
            ) {
                out.push(
                    value
                );
            }
        };

        push(
            host?.answerDataParams
        );

        let answerData =
            parseMaybeJSON(
                host?.answerData
            );

        if (
            answerData &&
            typeof answerData ===
                "object"
        ) {
            push(
                answerData.params
            );
        }

        push(
            host?.jsonQuestion
                ?.answerDataParams
        );

        return [
            ...new Set(
                out
            )
        ];
    }

    function getTrueFalseOrderPayload(
        host,
        count
    ) {
        if (
            !host ||
            !Number.isInteger(
                count
            ) ||
            count <= 0
        ) {
            return null;
        }

        const candidates =
            getTrueFalseParamsCandidates(
                host
            );

        for (
            const params
            of candidates
        ) {
            const order =
                extractOrder(
                    params,
                    count
                );

            if (
                order
            ) {
                return {
                    params,
                    order,
                    source:
                        params ===
                        parseMaybeJSON(
                            host?.answerDataParams
                        )
                            ? "answerDataParams"
                            : "fallback-params"
                };
            }
        }

        return null;
    }

    function getTrueFalseMappedAnswers(
        host
    ) {
        const correctMap =
            getTrueFalseCorrectMap(
                host
            );

        if (
            !correctMap ||
            !correctMap.size
        ) {
            return [];
        }

        const count =
            correctMap.size;

        const orderPayload =
            getTrueFalseOrderPayload(
                host,
                count
            );

        if (
            !orderPayload
        ) {
            return [];
        }

        const {
            order
        } =
            orderPayload;

        if (
            !Array.isArray(
                order
            ) ||
            order.length !==
                count
        ) {
            return [];
        }

        const result = [];

        for (
            let domIndex = 0;
            domIndex < count;
            domIndex++
        ) {
            const originalIndex =
                Number(
                    order[
                        domIndex
                    ]
                );

            if (
                !Number.isInteger(
                    originalIndex
                ) ||
                originalIndex < 0 ||
                !correctMap.has(
                    originalIndex
                )
            ) {
                return [];
            }

            const correct =
                correctMap.get(
                    originalIndex
                );

            result.push({
                domIndex,
                originalIndex,
                correct,
                answer:
                    correct
                        ? "Đ"
                        : "S"
            });
        }

        return result;
    }

    function getTrueFalseSignature(
        answers
    ) {
        if (
            Array.isArray(
                answers
            ) &&
            answers.length &&
            !Array.isArray(
                answers[0]
            ) &&
            typeof answers[0] ===
                "object"
        ) {
            return answers
                .map(
                    item =>
                        `${item.domIndex}:${item.originalIndex}:${item.correct ? 1 : 0}`
                )
                .join(",");
        }

        return (
            answers ||
            []
        )
            .map(
                (
                    [
                        key,
                        value
                    ]
                ) =>
                    String(key) +
                    ":" +
                    (
                        value
                            ? "1"
                            : "0"
                    )
            )
            .join(",");
    }

    function getTrueFalseRuntimeSignature(
        host
    ) {
        const mapped =
            getTrueFalseMappedAnswers(
                host
            );

        if (
            !mapped.length
        ) {
            return "";
        }

        const orderPayload =
            getTrueFalseOrderPayload(
                host,
                mapped.length
            );

        if (
            !orderPayload
        ) {
            return "";
        }

        return [
            orderPayload.order
                .join(","),

            mapped
                .map(
                    item =>
                        `${item.domIndex}:${item.originalIndex}:${item.correct ? 1 : 0}`
                )
                .join(",")
        ].join("|");
    }

    function isTrueFalseHostCandidate(
        el
    ) {
        if (!el)
            return false;

        const tag =
            String(
                el.tagName ||
                ""
            ).toUpperCase();

        if (
            tag ===
            "TYPE-TRUE-FALSE-MOBILE"
        ) {
            return true;
        }

        if (
            tag.includes(
                "TRUE-FALSE"
            )
        ) {
            return true;
        }

        try {
            return (
                getTrueFalseAnswerEntries(
                    el
                ).length > 0 &&
                getTrueFalseParamsCandidates(
                    el
                ).length > 0
            );

        } catch {
            return false;
        }
    }

    function scanTrueFalseHosts(
        root = document,
        out = [],
        seen = new Set()
    ) {
        if (
            !root?.querySelectorAll
        ) {
            return out;
        }

        let all = [];

        try {
            all = [
                ...root.querySelectorAll(
                    "*"
                )
            ];

        } catch {
            return out;
        }

        for (
            const el
            of all
        ) {
            if (
                seen.has(
                    el
                )
            ) {
                continue;
            }

            seen.add(
                el
            );

            try {
                if (
                    isTrueFalseHostCandidate(
                        el
                    )
                ) {
                    out.push(
                        el
                    );
                }

                if (
                    el.shadowRoot
                ) {
                    scanTrueFalseHosts(
                        el.shadowRoot,
                        out,
                        seen
                    );
                }

            } catch {}
        }

        return out;
    }

    function getTrueFalseHosts() {
        return [
            ...new Set(
                scanTrueFalseHosts(
                    document,
                    [],
                    new Set()
                )
            )
        ];
    }

    function trueFalseChoiceValue(
        el
    ) {
        const t =
            norm(
                el?.innerText ||
                el?.textContent ||
                ""
            );

        if (
            t === "đ" ||
            t === "đúng"
        ) {
            return true;
        }

        if (
            t === "s" ||
            t === "sai"
        ) {
            return false;
        }

        return null;
    }

    function getTrueFalseButtons(
        host
    ) {
        const root =
            host?.shadowRoot ||
            host?.renderRoot ||
            host;

        if (!root)
            return [];

        const all = [
            root,
            ...deepElements(
                root
            )
        ];

        const candidates = [];

        for (
            const el
            of all
        ) {
            if (
                !el ||
                el.nodeType !==
                    1 ||
                !isVisible(
                    el
                )
            ) {
                continue;
            }

            const value =
                trueFalseChoiceValue(
                    el
                );

            if (
                value ===
                null
            ) {
                continue;
            }

            let childSame =
                false;

            try {
                childSame =
                    [
                        ...el.children
                    ].some(
                        child =>
                            trueFalseChoiceValue(
                                child
                            ) ===
                            value
                    );

            } catch {}

            if (
                childSame
            ) {
                continue;
            }

            let clickable =
                el;

            try {
                clickable =
                    el.closest(
                        "button,[role='button'],[role='radio'],label,.qiradio"
                    ) ||
                    el;

            } catch {}

            candidates.push(
                clickable
            );
        }

        return [
            ...new Set(
                candidates
            )
        ].filter(
            isVisible
        );
    }

    function groupTrueFalseRows(
        buttons
    ) {
        const positioned =
            buttons
                .map(
                    el => {
                        const rect =
                            el
                                .getBoundingClientRect();

                        return {
                            el,

                            value:
                                trueFalseChoiceValue(
                                    el
                                ),

                            top:
                                rect.top,

                            left:
                                rect.left,

                            centerY:
                                rect.top +
                                rect.height /
                                    2,

                            height:
                                rect.height
                        };
                    }
                )
                .filter(
                    x =>
                        x.value !==
                        null
                )
                .sort(
                    (
                        a,
                        b
                    ) => {
                        if (
                            Math.abs(
                                a.centerY -
                                b.centerY
                            ) >
                            10
                        ) {
                            return (
                                a.centerY -
                                b.centerY
                            );
                        }

                        return (
                            a.left -
                            b.left
                        );
                    }
                );

        const rows = [];

        for (
            const item
            of positioned
        ) {
            const tolerance =
                Math.max(
                    16,
                    item.height *
                        0.7
                );

            let row =
                rows.find(
                    r =>
                        Math.abs(
                            r.centerY -
                            item.centerY
                        ) <=
                        tolerance
                );

            if (!row) {
                row = {
                    centerY:
                        item.centerY,

                    items:
                        []
                };

                rows.push(
                    row
                );
            }

            row.items.push(
                item
            );

            row.centerY =
                row.items.reduce(
                    (
                        sum,
                        x
                    ) =>
                        sum +
                        x.centerY,
                    0
                ) /
                row.items.length;
        }

        rows.sort(
            (
                a,
                b
            ) =>
                a.centerY -
                b.centerY
        );

        return rows
            .map(
                row => {
                    const unique =
                        new Map();

                    for (
                        const item
                        of row.items.sort(
                            (
                                a,
                                b
                            ) =>
                                a.left -
                                b.left
                        )
                    ) {
                        if (
                            !unique.has(
                                item.value
                            )
                        ) {
                            unique.set(
                                item.value,
                                item.el
                            );
                        }
                    }

                    return {
                        trueEl:
                            unique.get(
                                true
                            ) ||
                            null,

                        falseEl:
                            unique.get(
                                false
                            ) ||
                            null,

                        items:
                            row.items,

                        centerY:
                            row.centerY
                    };
                }
            )
            .filter(
                row =>
                    row.trueEl &&
                    row.falseEl
            );
    }

    function resolveTrueFalseRows(
        host,
        expectedCount
    ) {
        const buttons =
            getTrueFalseButtons(
                host
            );

        let rows =
            groupTrueFalseRows(
                buttons
            );

        if (
            rows.length ===
            expectedCount
        ) {
            return rows;
        }

        const sorted =
            buttons
                .slice()
                .sort(
                    (
                        a,
                        b
                    ) => {
                        const A =
                            a
                                .getBoundingClientRect();

                        const B =
                            b
                                .getBoundingClientRect();

                        const Ay =
                            A.top +
                            A.height /
                                2;

                        const By =
                            B.top +
                            B.height /
                                2;

                        if (
                            Math.abs(
                                Ay -
                                By
                            ) >
                            10
                        ) {
                            return (
                                Ay -
                                By
                            );
                        }

                        return (
                            A.left -
                            B.left
                        );
                    }
                );

        // Extra candidates can cause adjacent-pair fallback to join
        // a choice from the wrong statement. Refuse ambiguous layouts.
        if (
            sorted.length !==
            expectedCount * 2
        ) {
            warn(
                "TF: ambiguous choice count, skip fallback:",
                sorted.length,
                expectedCount * 2
            );
            return [];
        }

        rows = [];

        for (
            let i = 0;
            i <
                expectedCount;
            i++
        ) {
            const pair =
                sorted.slice(
                    i * 2,
                    i * 2 + 2
                );

            const trueEl =
                pair.find(
                    el =>
                        trueFalseChoiceValue(
                            el
                        ) ===
                        true
                ) ||
                null;

            const falseEl =
                pair.find(
                    el =>
                        trueFalseChoiceValue(
                            el
                        ) ===
                        false
                ) ||
                null;

            if (
                !trueEl ||
                !falseEl
            ) {
                return [];
            }

            rows.push({
                trueEl,
                falseEl,
                items:
                    pair
            });
        }

        return rows;
    }

    function isTrueFalseSelected(
        el
    ) {
        if (!el)
            return false;

        const parent = el.closest?.(
            ".qiradio,button,label,[role='radio'],[role='button']"
        );

        const nodes = [
            el,
            parent,
            el.querySelector?.("input[type='radio'],input[type='checkbox']"),
            parent?.querySelector?.("input[type='radio'],input[type='checkbox']")
        ].filter(Boolean);

        for (
            const node
            of nodes
        ) {
            try {
                if (
                    node.classList
                        ?.contains(
                            "selected"
                        ) ||

                    node.classList
                        ?.contains(
                            "checked"
                        ) ||

                    node.classList
                        ?.contains(
                            "qchecked"
                        ) ||

                    node.classList
                        ?.contains(
                            "active"
                        ) ||

                    node.checked === true ||

                    node.getAttribute?.(
                        "aria-checked"
                    ) === "true" ||

                    node.getAttribute?.(
                        "aria-selected"
                    ) === "true" ||

                    node.getAttribute?.(
                        "aria-pressed"
                    ) === "true"
                ) {
                    return true;
                }

            } catch {}
        }

        return false;
    }

    function getTrueFalseSelectedValue(
        row
    ) {
        if (!row)
            return null;

        const T =
            isTrueFalseSelected(
                row.trueEl
            );

        const F =
            isTrueFalseSelected(
                row.falseEl
            );

        if (
            T &&
            !F
        ) {
            return true;
        }

        if (
            F &&
            !T
        ) {
            return false;
        }

        return null;
    }

    async function clickTrueFalseElement(
        el
    ) {
        if (!el)
            return false;

        try {
            el.scrollIntoView({
                block:
                    "center",

                inline:
                    "center"
            });

        } catch {}

        await sleep(
            70
        );

        /*
         * Native click() là cách đã test trực tiếp và OLM nhận đúng.
         */
        try {
            if (
                typeof el.click ===
                "function"
            ) {
                el.click();

                return true;
            }

        } catch {}

        return await realClickElement(
            el
        );
    }

    function scoreTrueFalseHost(
        host
    ) {
        const entries =
            getTrueFalseAnswerEntries(
                host
            );

        const count =
            entries.length;

        if (
            !count
        ) {
            return null;
        }

        const orderPayload =
            getTrueFalseOrderPayload(
                host,
                count
            );

        if (
            !orderPayload
        ) {
            return null;
        }

        const mapped =
            getTrueFalseMappedAnswers(
                host
            );

        if (
            mapped.length !==
            count
        ) {
            return null;
        }

        const buttons =
            getTrueFalseButtons(
                host
            );

        const rows =
            resolveTrueFalseRows(
                host,
                count
            );

        if (
            rows.length !==
            count
        ) {
            return null;
        }

        const visibleButtons =
            buttons.filter(
                isActuallyOnScreen
            ).length;

        const tag =
            String(
                host.tagName ||
                ""
            ).toUpperCase();

        let score =
            0;

        // Visibility/connection must outrank a tag-name preference.
        // Old hidden hosts sometimes remain in SPA transitions.
        if (isActuallyOnScreen(host)) {
            score += 10000000;
        }

        if (host.isConnected) {
            score += 1000000;
        }

        if (
            tag ===
            "TYPE-TRUE-FALSE-MOBILE"
        ) {
            score += 100000;
        }

        score += visibleButtons * 10000;
        score += buttons.length * 1000;

        return {
            host,
            entries,
            count,
            orderPayload,
            mapped,
            buttons,
            rows,
            visibleButtons,
            score
        };
    }

    function getActiveTrueFalseHost() {
        const hosts =
            getTrueFalseHosts();

        if (
            !hosts.length
        ) {
            return null;
        }

        const ranked =
            hosts
                .map(
                    scoreTrueFalseHost
                )
                .filter(
                    Boolean
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        if (
            CONFIG.debug &&
            ranked.length
        ) {
            console.log(
                "===== TF HOST RANK v1.5.0 ====="
            );

            console.table(
                ranked.map(
                    (
                        x,
                        i
                    ) => ({
                        i,

                        tag:
                            x.host
                                ?.tagName ||
                            "",

                        id:
                            getHostPrimaryId(
                                x.host
                            ),

                        count:
                            x.count,

                        buttons:
                            x.buttons.length,

                        visibleButtons:
                            x.visibleButtons,

                        rows:
                            x.rows.length,

                        order:
                            x.orderPayload
                                .order
                                .join(","),

                        mapped:
                            x.mapped
                                .map(
                                    item =>
                                        item.answer
                                )
                                .join(" "),

                        score:
                            x.score
                    })
                )
            );
        }

        return (
            ranked[0]
                ?.host ||
            null
        );
    }

    function getTrueFalseContext() {
        const host =
            getActiveTrueFalseHost();

        if (!host)
            return null;

        const mappedAnswers =
            getTrueFalseMappedAnswers(
                host
            );

        if (
            !mappedAnswers.length
        ) {
            return null;
        }

        const rows =
            resolveTrueFalseRows(
                host,
                mappedAnswers.length
            );

        if (
            rows.length !==
            mappedAnswers.length
        ) {
            return null;
        }

        const currentId =
            getHostPrimaryId(
                host
            );

        const title =
            norm(
                host
                    ?.jsonQuestion
                    ?.title ||
                ""
            );

        return {
            type:
                "true-false",

            host,

            mappedAnswers,

            answers:
                mappedAnswers.map(
                    item => [
                        item.domIndex,
                        item.correct
                    ]
                ),

            rows,

            currentId,

            title,

            signature:
                getTrueFalseRuntimeSignature(
                    host
                ),

            method:
                "property-scan+mapCorrectAnswer+answerDataParams.order+native-click"
        };
    }

    function findMatchingTrueFalseHost(
        expected
    ) {
        const ranked =
            getTrueFalseHosts()
                .map(
                    scoreTrueFalseHost
                )
                .filter(
                    Boolean
                )
                .filter(
                    x => {
                        const signature =
                            getTrueFalseRuntimeSignature(
                                x.host
                            );

                        if (
                            signature !==
                            expected.signature
                        ) {
                            return false;
                        }

                        const id =
                            getHostPrimaryId(
                                x.host
                            );

                        if (
                            expected.currentId &&
                            expected.currentId !== id
                        ) {
                            return false;
                        }

                        return true;
                    }
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        return (
            ranked[0]
                ?.host ||
            null
        );
    }

    function validateTrueFalseSnapshot(
        expected,
        host
    ) {
        if (!host)
            return false;

        const mapped =
            getTrueFalseMappedAnswers(
                host
            );

        if (
            mapped.length !==
            expected.answers.length
        ) {
            return false;
        }

        const signature =
            getTrueFalseRuntimeSignature(
                host
            );

        if (
            !signature ||
            signature !==
            expected.signature
        ) {
            return false;
        }

        const currentId =
            getHostPrimaryId(
                host
            );

        if (
            expected.currentId &&
            currentId &&
            expected.currentId !==
                currentId
        ) {
            return false;
        }

        return true;
    }

    async function runTrueFalseHandler(
        context
    ) {
        const expected = {
            currentId:
                context.currentId,

            title:
                context.title,

            signature:
                context.signature,

            answers:
                context.mappedAnswers.map(
                    item => ({
                        domIndex:
                            item.domIndex,

                        originalIndex:
                            item.originalIndex,

                        correct:
                            item.correct,

                        answer:
                            item.answer
                    })
                )
        };

        let host =
            context.host;

        log(
            "HANDLER true-false SAFE v1.5.1:",
            {
                id:
                    expected.currentId,

                count:
                    expected.answers.length,

                expected:
                    expected.answers
                        .map(
                            item =>
                                item.answer
                        )
                        .join(" "),

                method:
                    context.method
            }
        );

        if (
            CONFIG.debug
        ) {
            console.log(
                "TF mapCorrectAnswer:",
                host
                    ?.mapCorrectAnswer
            );

            console.log(
                "TF answerDataParams:",
                host
                    ?.answerDataParams
            );

            console.table(
                expected.answers.map(
                    (
                        item,
                        i
                    ) => ({
                        row:
                            i + 1,

                        domIndex:
                            item.domIndex,

                        originalIndex:
                            item.originalIndex,

                        answer:
                            item.answer
                    })
                )
            );
        }

        for (
            let i = 0;
            i <
                expected.answers.length;
            i++
        ) {
            if (
                !host?.isConnected ||
                !validateTrueFalseSnapshot(
                    expected,
                    host
                )
            ) {
                host =
                    findMatchingTrueFalseHost(
                        expected
                    );
            }

            if (!host) {
                error(
                    "TF: mất host tại row",
                    i + 1
                );

                return false;
            }

            const rows =
                resolveTrueFalseRows(
                    host,
                    expected.answers.length
                );

            if (
                rows.length !==
                expected.answers.length
            ) {
                error(
                    "TF: row count thay đổi:",
                    rows.length,
                    "/",
                    expected.answers.length
                );

                return false;
            }

            const answerInfo =
                expected.answers[i];

            const row =
                rows[i];

            const correct =
                answerInfo.correct;

            const selectedBefore =
                getTrueFalseSelectedValue(
                    row
                );

            if (
                selectedBefore ===
                correct
            ) {
                log(
                    `TF ${i + 1}/${expected.answers.length}:`,
                    "đã đúng sẵn",
                    answerInfo.answer
                );

                continue;
            }

            const target =
                correct
                    ? row.trueEl
                    : row.falseEl;

            if (!target) {
                error(
                    "TF: thiếu target row",
                    i + 1
                );

                return false;
            }

            log(
                `TF ${i + 1}/${expected.answers.length}:`,
                `DOM=${answerInfo.domIndex}`,
                `original=${answerInfo.originalIndex}`,
                `CLICK ${answerInfo.answer}`
            );

            const clicked =
                await clickTrueFalseElement(
                    target
                );

            if (!clicked) {
                error(
                    "TF click lỗi row",
                    i + 1
                );

                return false;
            }

            await sleep(
                CONFIG
                    .trueFalseAfterSelectMs
            );

            /*
             * Re-query row trên CHÍNH host hiện tại.
             * Không chọn lại host sau mỗi click nếu host chưa bị replace,
             * tránh nhảy sang stale component khác.
             */
            if (
                !host?.isConnected
            ) {
                host =
                    findMatchingTrueFalseHost(
                        expected
                    );

                if (!host) {
                    error(
                        "TF: host bị replace và không reacquire được"
                    );

                    return false;
                }
            }

            const verifyRows =
                resolveTrueFalseRows(
                    host,
                    expected.answers.length
                );

            if (
                verifyRows.length !==
                expected.answers.length
            ) {
                error(
                    "TF: verify row count fail"
                );

                return false;
            }

            let selectedAfter =
                getTrueFalseSelectedValue(
                    verifyRows[i]
                );

            // Give reactive rendering a short chance to settle without
            // clicking the same option again (which may toggle it).
            for (
                let attempt = 0;
                attempt < 6 && selectedAfter !== correct;
                attempt++
            ) {
                await sleep(110);
                if (!host?.isConnected) break;
                const updatedRows = resolveTrueFalseRows(
                    host,
                    expected.answers.length
                );
                if (updatedRows.length !== expected.answers.length) break;
                selectedAfter = getTrueFalseSelectedValue(updatedRows[i]);
            }

            // Unknown is NOT a successful click. Never submit an
            // unverified T/F selection.
            if (
                selectedAfter === null ||
                selectedAfter !== correct
            ) {
                error(
                    "TF VERIFY CLICK FAIL:",
                    {
                        row:
                            i + 1,

                        wanted:
                            answerInfo.answer,

                        selected:
                            selectedAfter === null
                                ? "?"
                                : (selectedAfter ? "Đ" : "S")
                    }
                );

                return false;
            }
        }

        if (
            !host?.isConnected ||
            !validateTrueFalseSnapshot(
                expected,
                host
            )
        ) {
            host =
                findMatchingTrueFalseHost(
                    expected
                );
        }

        if (!host) {
            error(
                "TF: không có final host"
            );

            return false;
        }

        const finalRows =
            resolveTrueFalseRows(
                host,
                expected.answers.length
            );

        if (
            finalRows.length !==
            expected.answers.length
        ) {
            error(
                "TF FINAL rows fail"
            );

            return false;
        }

        for (
            let i = 0;
            i <
                expected.answers.length;
            i++
        ) {
            const selected =
                getTrueFalseSelectedValue(
                    finalRows[i]
                );

            if (
                selected === null ||
                selected !== expected.answers[i].correct
            ) {
                error(
                    "TF FINAL VERIFY FAIL row:",
                    i + 1
                );

                return false;
            }
        }

        if (!validateTrueFalseSnapshot(expected, host)) {
            error("TF: context changed before submit");
            return false;
        }

        log(
            "TF: đã chọn đủ",
            expected.answers.length,
            "mệnh đề theo mapCorrectAnswer + answerDataParams.order"
        );

        const checked =
            await clickCheckAnswer(
                host
            );

        if (!checked)
            return false;

        log(
            "PASS true-false SAFE v1.5.1:",
            expected.currentId ||
            "no-id"
        );

        return true;
    }

    // ============================================================
    // HANDLER 3 - GROUP LIST
    // ============================================================

    function cleanGroupListText(
        value
    ) {
        return String(
            value || ""
        )
            .normalize("NFC")
            .replace(
                /[\u200B-\u200D\uFEFF]/g,
                ""
            )
            .replace(
                /\|+/g,
                " "
            )
            .replace(
                /\s+/g,
                " "
            )
            .trim();
    }

    function groupListNorm(
        value
    ) {
        const subscriptMap = {
            "₀": "0",
            "₁": "1",
            "₂": "2",
            "₃": "3",
            "₄": "4",
            "₅": "5",
            "₆": "6",
            "₇": "7",
            "₈": "8",
            "₉": "9"
        };

        return cleanGroupListText(
            value
        )
            .replace(
                /[₀₁₂₃₄₅₆₇₈₉]/g,
                c =>
                    subscriptMap[c] ||
                    c
            )
            .replace(
                /\s+/g,
                ""
            )
            .toLowerCase();
    }

    function getGroupListRoot(
        host
    ) {
        return (
            host?.shadowRoot ||
            host?.renderRoot ||
            host ||
            null
        );
    }

    function getGroupListHosts() {
        return deepQueryAll(
            "type-group-list-mobile"
        );
    }

    function getActiveGroupListHost() {
        const hosts =
            getGroupListHosts();

        return (
            hosts.find(
                isActuallyOnScreen
            ) ||

            hosts.find(
                isVisible
            ) ||

            null
        );
    }

    function getGroupListQuestionJSON(
        host
    ) {
        const candidates = [
            host?.jsonQuestion?.json,
            host?.json_question_init?.json,
            host?.json_question_init,
            host?.jsonQuestion
        ];

        for (
            let value
            of candidates
        ) {
            if (
                value === undefined ||
                value === null
            ) {
                continue;
            }

            for (
                let i = 0;
                i < 2;
                i++
            ) {
                if (
                    typeof value !==
                    "string"
                ) {
                    break;
                }

                const parsed =
                    parseMaybeJSON(
                        value
                    );

                if (
                    parsed === value
                ) {
                    break;
                }

                value =
                    parsed;
            }

            if (
                value &&
                typeof value ===
                    "object"
            ) {
                return value;
            }
        }

        return null;
    }

    function getGroupListRealGroups(
        host
    ) {
        const root =
            getGroupListRoot(
                host
            );

        if (
            !root?.querySelectorAll
        ) {
            return [];
        }

        const out = [];
        const seen = new Set();

        const candidates =
            deepQueryAll(
                "[data-group-name]",
                root
            );

        for (
            const el
            of candidates
        ) {
            const name =
                cleanGroupListText(
                    el.getAttribute?.(
                        "data-group-name"
                    )
                );

            if (!name)
                continue;

            if (
                groupListNorm(
                    name
                ) ===
                groupListNorm(
                    "Chưa phân loại"
                )
            ) {
                continue;
            }

            const key =
                groupListNorm(
                    name
                );

            if (
                !key ||
                seen.has(
                    key
                )
            ) {
                continue;
            }

            seen.add(
                key
            );

            out.push(
                name
            );
        }

        return out;
    }

    function resolveGroupListName(
        rawName,
        realGroups
    ) {
        const cleaned =
            cleanGroupListText(
                rawName
            );

        const wanted =
            groupListNorm(
                cleaned
            );

        if (!wanted)
            return "";

        let match =
            realGroups.find(
                group =>
                    groupListNorm(
                        group
                    ) ===
                    wanted
            );

        if (match)
            return match;

        match =
            realGroups.find(
                group => {
                    const G =
                        groupListNorm(
                            group
                        );

                    return (
                        wanted.includes(
                            G
                        ) ||
                        G.includes(
                            wanted
                        )
                    );
                }
            );

        return (
            match ||
            cleaned
        );
    }

    function collectGroupListPairItems(
        node,
        out = []
    ) {
        if (
            !node ||
            typeof node !==
                "object"
        ) {
            return out;
        }

        if (
            Array.isArray(
                node
            )
        ) {
            node.forEach(
                child =>
                    collectGroupListPairItems(
                        child,
                        out
                    )
            );

            return out;
        }

        if (
            node.pairID !==
                undefined &&
            node.pairID !==
                null &&
            String(
                node.pairID
            ).trim()
        ) {
            const text =
                cleanGroupListText(
                    getText(
                        node
                    )
                );

            if (text) {
                out.push({
                    text,

                    pairID:
                        String(
                            node.pairID
                        )
                });
            }
        }

        for (
            const value
            of Object.values(
                node
            )
        ) {
            if (
                value &&
                typeof value ===
                    "object"
            ) {
                collectGroupListPairItems(
                    value,
                    out
                );
            }
        }

        return out;
    }

    function getGroupListTextWithoutItems(
        node
    ) {
        if (!node)
            return "";

        if (
            typeof node ===
                "object" &&
            node.pairID !==
                undefined &&
            node.pairID !==
                null &&
            String(
                node.pairID
            ).trim()
        ) {
            return "";
        }

        if (
            typeof node.text ===
            "string"
        ) {
            return node.text;
        }

        if (
            Array.isArray(
                node.children
            )
        ) {
            return cleanGroupListText(
                node.children
                    .map(
                        getGroupListTextWithoutItems
                    )
                    .filter(
                        Boolean
                    )
                    .join(
                        " "
                    )
            );
        }

        return "";
    }

    function buildGroupListAnswerMap(
        host
    ) {
        const json =
            getGroupListQuestionJSON(
                host
            );

        if (!json)
            return [];

        const realGroups =
            getGroupListRealGroups(
                host
            );

        if (
            !realGroups.length
        ) {
            return [];
        }

        const groups =
            [];

        function walk(
            node
        ) {
            if (
                !node ||
                typeof node !==
                    "object"
            ) {
                return;
            }

            if (
                Array.isArray(
                    node
                )
            ) {
                node.forEach(
                    walk
                );

                return;
            }

            if (
                node.type ===
                "olm-list-item"
            ) {
                const items =
                    collectGroupListPairItems(
                        node,
                        []
                    );

                if (
                    items.length
                ) {
                    const rawGroup =
                        getGroupListTextWithoutItems(
                            node
                        );

                    const groupName =
                        resolveGroupListName(
                            rawGroup,
                            realGroups
                        );

                    if (
                        groupName
                    ) {
                        groups.push({
                            rawGroup,

                            group:
                                groupName,

                            items
                        });
                    }
                }
            }

            for (
                const value
                of Object.values(
                    node
                )
            ) {
                if (
                    value &&
                    typeof value ===
                        "object"
                ) {
                    walk(
                        value
                    );
                }
            }
        }

        walk(
            json
        );

        const answerMap = [];
        const seen = new Set();

        for (
            const group
            of groups
        ) {
            for (
                const item
                of group.items
            ) {
                const key =
                    groupListNorm(
                        item.text
                    ) +
                    "|" +
                    groupListNorm(
                        group.group
                    );

                if (
                    !key ||
                    seen.has(
                        key
                    )
                ) {
                    continue;
                }

                seen.add(
                    key
                );

                answerMap.push({
                    item:
                        cleanGroupListText(
                            item.text
                        ),

                    group:
                        cleanGroupListText(
                            group.group
                        ),

                    pairID:
                        item.pairID
                });
            }
        }

        return answerMap;
    }

    function getGroupListContext() {
        const host =
            getActiveGroupListHost();

        if (!host)
            return null;

        const mappings =
            buildGroupListAnswerMap(
                host
            );

        if (
            !mappings.length
        ) {
            return null;
        }

        return {
            type:
                "group-list",

            host,

            mappings,

            currentId:
                getHostPrimaryId(
                    host
                ),

            method:
                "json-pairID"
        };
    }

    function getGroupListItemText(
        el
    ) {
        if (!el)
            return "";

        return cleanGroupListText(
            el.querySelector?.(
                ".item-text"
            )?.textContent ||

            el.getAttribute?.(
                "name"
            ) ||

            el.textContent ||

            ""
        );
    }

    function jQueryLikeToArray(
        value
    ) {
        if (!value)
            return [];

        try {
            if (
                typeof value.toArray ===
                "function"
            ) {
                return value.toArray();
            }
        } catch {}

        try {
            if (
                typeof value.length ===
                "number"
            ) {
                return Array.from(
                    value
                );
            }
        } catch {}

        return [];
    }

    function getGroupListItemsInsideGroup(
        host,
        groupName
    ) {
        try {
            if (
                typeof host
                    ?.findGroupListByKey ===
                "function"
            ) {
                const groupList =
                    host.findGroupListByKey(
                        String(
                            groupName
                        )
                    );

                if (
                    groupList &&
                    groupList.length
                ) {
                    const found =
                        groupList.find?.(
                            ".drag-item"
                        );

                    return jQueryLikeToArray(
                        found
                    );
                }
            }

        } catch (
            e
        ) {
            if (
                CONFIG.debug
            ) {
                warn(
                    "group-list findGroupListByKey lỗi:",
                    groupName,
                    e
                );
            }
        }

        return [];
    }

    function groupListItemRenderedInGroup(
        host,
        itemName,
        groupName
    ) {
        const wanted =
            groupListNorm(
                itemName
            );

        return getGroupListItemsInsideGroup(
            host,
            groupName
        ).some(
            el =>
                groupListNorm(
                    getGroupListItemText(
                        el
                    )
                ) ===
                wanted
        );
    }

    async function waitGroupListItemInGroup(
        host,
        itemName,
        groupName,
        timeout =
            CONFIG.groupListMoveTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            if (
                groupListItemRenderedInGroup(
                    host,
                    itemName,
                    groupName
                )
            ) {
                return true;
            }

            await sleep(
                80
            );
        }

        return false;
    }

    function findGroupListItem(
        host,
        itemName
    ) {
        const wanted =
            groupListNorm(
                itemName
            );

        const unclassified =
            getGroupListItemsInsideGroup(
                host,
                "Chưa phân loại"
            );

        const fromUnclassified =
            unclassified.find(
                el =>
                    groupListNorm(
                        getGroupListItemText(
                            el
                        )
                    ) ===
                    wanted
            );

        if (
            fromUnclassified
        ) {
            return fromUnclassified;
        }

        const root =
            getGroupListRoot(
                host
            );

        if (
            !root?.querySelectorAll
        ) {
            return null;
        }

        const all =
            deepQueryAll(
                ".drag-item",
                root
            );

        return (
            all.find(
                el =>
                    isVisible(
                        el
                    ) &&
                    groupListNorm(
                        getGroupListItemText(
                            el
                        )
                    ) ===
                    wanted
            ) ||

            all.find(
                el =>
                    groupListNorm(
                        getGroupListItemText(
                            el
                        )
                    ) ===
                    wanted
            ) ||

            null
        );
    }

    async function waitGroupListPopupOptions(
        timeout =
            CONFIG.groupListPopupTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            const options =
                deepQueryAll(
                    ".name-group-item"
                ).filter(
                    isVisible
                );

            if (
                options.length
            ) {
                return options;
            }

            await sleep(
                80
            );
        }

        return [];
    }

    function findGroupListPopupTarget(
        options,
        groupName
    ) {
        const wanted =
            groupListNorm(
                groupName
            );

        return (
            options.find(
                el =>
                    groupListNorm(
                        el.getAttribute?.(
                            "data-group-name"
                        )
                    ) ===
                    wanted
            ) ||

            options.find(
                el =>
                    groupListNorm(
                        el.innerText ||
                        el.textContent
                    ) ===
                    wanted
            ) ||

            null
        );
    }

    async function runGroupListHandler(
        context
    ) {
        const {
            host,
            mappings
        } =
            context;

        log(
            "HANDLER group-list:",
            {
                id:
                    context.currentId,

                items:
                    mappings.length,

                method:
                    context.method
            }
        );

        if (
            typeof host
                ?.findGroupListByKey !==
            "function"
        ) {
            error(
                "group-list: host không có findGroupListByKey"
            );

            return false;
        }

        if (
            CONFIG.debug
        ) {
            console.table(
                mappings.map(
                    (
                        mapping,
                        i
                    ) => ({
                        i,

                        item:
                            mapping.item,

                        group:
                            mapping.group,

                        pairID:
                            mapping.pairID
                    })
                )
            );
        }

        for (
            let i = 0;
            i <
                mappings.length;
            i++
        ) {
            const mapping =
                mappings[i];

            log(
                `GROUP ${i + 1}/${mappings.length}:`,
                mapping.item,
                "→",
                mapping.group
            );

            if (
                groupListItemRenderedInGroup(
                    host,
                    mapping.item,
                    mapping.group
                )
            ) {
                log(
                    "Đã đúng sẵn:",
                    mapping.item,
                    "→",
                    mapping.group
                );

                continue;
            }

            const item =
                findGroupListItem(
                    host,
                    mapping.item
                );

            if (!item) {
                error(
                    "group-list: không tìm thấy item:",
                    mapping.item
                );

                return false;
            }

            log(
                "CLICK ITEM:",
                mapping.item
            );

            const clickedItem =
                await realClickElement(
                    item
                );

            if (
                !clickedItem
            ) {
                error(
                    "group-list: click item thất bại:",
                    mapping.item
                );

                return false;
            }

            const popupOptions =
                await waitGroupListPopupOptions();

            if (
                !popupOptions.length
            ) {
                error(
                    "group-list: popup không mở:",
                    mapping.item
                );

                return false;
            }

            const target =
                findGroupListPopupTarget(
                    popupOptions,
                    mapping.group
                );

            if (!target) {
                error(
                    "group-list: popup thiếu group:",
                    mapping.group
                );

                return false;
            }

            log(
                "CLICK GROUP:",
                mapping.group
            );

            const clickedGroup =
                await realClickElement(
                    target
                );

            if (
                !clickedGroup
            ) {
                error(
                    "group-list: click group thất bại:",
                    mapping.group
                );

                return false;
            }

            const moved =
                await waitGroupListItemInGroup(
                    host,
                    mapping.item,
                    mapping.group
                );

            if (
                !moved
            ) {
                error(
                    "group-list VERIFY FAIL:",
                    mapping.item,
                    "→",
                    mapping.group
                );

                return false;
            }

            log(
                "MOVE OK:",
                mapping.item,
                "→",
                mapping.group
            );

            await sleep(
                CONFIG
                    .groupListAfterMoveMs
            );
        }

        const verify =
            mappings.map(
                mapping => ({
                    item:
                        mapping.item,

                    group:
                        mapping.group,

                    ok:
                        groupListItemRenderedInGroup(
                            host,
                            mapping.item,
                            mapping.group
                        )
                })
            );

        if (
            CONFIG.debug
        ) {
            console.log(
                "===== GROUP-LIST FINAL VERIFY ====="
            );

            console.table(
                verify
            );
        }

        if (
            verify.some(
                x =>
                    !x.ok
            )
        ) {
            error(
                "group-list: vẫn còn item chưa đúng group"
            );

            return false;
        }

        log(
            "GROUP-LIST: tất cả item đã đúng nhóm"
        );

        const checked =
            await clickCheckAnswer(
                host
            );

        if (
            !checked
        ) {
            return false;
        }

        log(
            "PASS group-list:",
            context.currentId ||
            host?.jsonQuestion
                ?.title ||
            "no-id"
        );

        return true;
    }

    // ============================================================
    // HANDLER 4 - DRAG TEXT / SELECT IN BLANK
    // ============================================================

    function getDragTextRoot(
        host
    ) {
        return (
            host?.shadowRoot ||
            host?.renderRoot ||
            host ||
            null
        );
    }

    function getDragTextHosts() {
        const direct =
            deepQueryAll(
                "type-drag-text-mobile"
            );

        const fallback =
            direct.length
                ? []
                : deepElements(
                    document
                ).filter(
                    el =>
                        String(
                            el?.tagName ||
                            ""
                        ).toUpperCase() ===
                        "TYPE-DRAG-TEXT-MOBILE"
                );

        return [
            ...new Set([
                ...direct,
                ...fallback
            ])
        ];
    }

    function dragTextNodeText(
        value
    ) {
        if (
            value === undefined ||
            value === null
        ) {
            return "";
        }

        if (
            Array.isArray(
                value
            )
        ) {
            return value
                .map(
                    dragTextNodeText
                )
                .filter(
                    Boolean
                )
                .join(
                    " "
                )
                .trim();
        }

        if (
            typeof value ===
            "string"
        ) {
            return value.trim();
        }

        if (
            typeof value ===
            "number" ||
            typeof value ===
            "boolean"
        ) {
            return String(
                value
            );
        }

        if (
            typeof value.text ===
            "string" &&
            value.text.trim()
        ) {
            return value.text.trim();
        }

        if (
            typeof value.name ===
            "string" &&
            value.name.trim()
        ) {
            return value.name.trim();
        }

        if (
            Array.isArray(
                value.children
            )
        ) {
            const childText =
                value.children
                    .map(
                        dragTextNodeText
                    )
                    .filter(
                        Boolean
                    )
                    .join(
                        " "
                    )
                    .trim();

            if (
                childText
            ) {
                return childText;
            }
        }

        try {
            if (
                value.nodeType ===
                1
            ) {
                return String(
                    value.innerText ||
                    value.textContent ||
                    value.getAttribute?.(
                        "name"
                    ) ||
                    ""
                )
                    .replace(
                        /\s+/g,
                        " "
                    )
                    .trim();
            }

        } catch {}

        return "";
    }

    function getDragTextAnswerCorrect(
        host
    ) {
        let raw =
            parseMaybeJSON(
                host?.answerCorrect
            );

        if (
            !raw ||
            typeof raw !==
            "object"
        ) {
            raw =
                parseMaybeJSON(
                    host?.jsonQuestion
                        ?.answerCorrect
                );
        }

        if (
            !raw ||
            typeof raw !==
            "object"
        ) {
            return [];
        }

        const entries = [];

        if (
            Array.isArray(
                raw
            )
        ) {
            raw.forEach(
                (
                    value,
                    blankIndex
                ) => {
                    const originalIndex =
                        Number(
                            value
                        );

                    if (
                        Number.isInteger(
                            originalIndex
                        ) &&
                        originalIndex >= 0
                    ) {
                        entries.push({
                            blankIndex,
                            originalIndex
                        });
                    }
                }
            );

        } else {
            for (
                const [
                    blankKey,
                    value
                ]
                of Object.entries(
                    raw
                )
            ) {
                const blankIndex =
                    Number(
                        blankKey
                    );

                const originalIndex =
                    Number(
                        value
                    );

                if (
                    !Number.isInteger(
                        blankIndex
                    ) ||
                    blankIndex < 0 ||
                    !Number.isInteger(
                        originalIndex
                    ) ||
                    originalIndex < 0
                ) {
                    continue;
                }

                entries.push({
                    blankIndex,
                    originalIndex
                });
            }
        }

        entries.sort(
            (
                a,
                b
            ) =>
                a.blankIndex -
                b.blankIndex
        );

        return entries;
    }

    function getDragTextOriginalNodes(
        host
    ) {
        const candidates = [
            host?.answerOptionNodes,
            host?.jsonQuestion
                ?.answerOptionNodes
        ];

        for (
            let value
            of candidates
        ) {
            value =
                parseMaybeJSON(
                    value
                );

            if (
                Array.isArray(
                    value
                ) &&
                value.length
            ) {
                return value;
            }
        }

        return [];
    }

    function getDragTextShuffledNodes(
        host
    ) {
        const candidates = [
            host?.shuffledOptionNodes,
            host?.jsonQuestion
                ?.shuffledOptionNodes
        ];

        for (
            let value
            of candidates
        ) {
            value =
                parseMaybeJSON(
                    value
                );

            if (
                Array.isArray(
                    value
                ) &&
                value.length
            ) {
                return value;
            }
        }

        return [];
    }

    function getDragTextOrder(
        host,
        optionCount
    ) {
        if (
            !Number.isInteger(
                optionCount
            ) ||
            optionCount <= 0
        ) {
            return null;
        }

        const candidates = [
            host?.answerDataParams,
            host?.answerData
                ?.params,
            host?.jsonQuestion
                ?.answerDataParams,
            host?.jsonQuestion
                ?.answerData
                ?.params
        ];

        for (
            const candidate
            of candidates
        ) {
            const order =
                extractOrder(
                    candidate,
                    optionCount
                );

            if (
                order
            ) {
                return order;
            }
        }

        return null;
    }

    function getDragTextExpectedAnswers(
        host
    ) {
        const answerCorrect =
            getDragTextAnswerCorrect(
                host
            );

        const originalNodes =
            getDragTextOriginalNodes(
                host
            );

        if (
            !answerCorrect.length ||
            !originalNodes.length
        ) {
            return [];
        }

        const order =
            getDragTextOrder(
                host,
                originalNodes.length
            );

        if (
            !order
        ) {
            return [];
        }

        const result = [];

        for (
            const item
            of answerCorrect
        ) {
            if (
                item.originalIndex >=
                originalNodes.length
            ) {
                return [];
            }

            const answer =
                dragTextNodeText(
                    originalNodes[
                        item.originalIndex
                    ]
                );

            if (
                !answer
            ) {
                return [];
            }

            const popupIndex =
                order.indexOf(
                    item.originalIndex
                );

            if (
                popupIndex < 0
            ) {
                return [];
            }

            result.push({
                blankIndex:
                    item.blankIndex,

                originalIndex:
                    item.originalIndex,

                popupIndex,

                answer
            });
        }

        return result;
    }

    function getDragTextBlanks(
        host
    ) {
        const root =
            getDragTextRoot(
                host
            );

        if (
            !root
        ) {
            return [];
        }

        let blanks =
            deepQueryAll(
                "span.dragtext.trigger, .dragtext.trigger",
                root
            ).filter(
                isVisible
            );

        if (
            !blanks.length
        ) {
            blanks =
                deepElements(
                    root
                ).filter(
                    el => {
                        if (
                            !el ||
                            el.nodeType !==
                            1 ||
                            !isVisible(
                                el
                            )
                        ) {
                            return false;
                        }

                        const cls =
                            String(
                                el.className ||
                                ""
                            );

                        return (
                            /dragtext/i.test(
                                cls
                            ) &&
                            /trigger/i.test(
                                cls
                            )
                        );
                    }
                );
        }

        return [
            ...new Set(
                blanks
            )
        ]
            .sort(
                (
                    a,
                    b
                ) => {
                    const A =
                        a.getBoundingClientRect();

                    const B =
                        b.getBoundingClientRect();

                    return (
                        A.top -
                        B.top ||
                        A.left -
                        B.left
                    );
                }
            );
    }

    function getDragTextSignature(
        host
    ) {
        const expected =
            getDragTextExpectedAnswers(
                host
            );

        const originalNodes =
            getDragTextOriginalNodes(
                host
            );

        const order =
            getDragTextOrder(
                host,
                originalNodes.length
            );

        if (
            !expected.length ||
            !order
        ) {
            return "";
        }

        return [
            order.join(
                ","
            ),

            expected
                .map(
                    item =>
                        item.blankIndex +
                        ":" +
                        item.originalIndex +
                        ":" +
                        item.popupIndex +
                        ":" +
                        norm(
                            item.answer
                        )
                )
                .join(
                    ","
                )
        ].join(
            "|"
        );
    }

    function scoreDragTextHost(
        host
    ) {
        if (
            !host ||
            !host.isConnected
        ) {
            return null;
        }

        const expected =
            getDragTextExpectedAnswers(
                host
            );

        if (
            !expected.length
        ) {
            return null;
        }

        const blanks =
            getDragTextBlanks(
                host
            );

        if (
            blanks.length !==
            expected.length
        ) {
            return null;
        }

        let score = 0;

        if (
            String(
                host.tagName ||
                ""
            ).toUpperCase() ===
            "TYPE-DRAG-TEXT-MOBILE"
        ) {
            score += 1000000;
        }

        if (
            isActuallyOnScreen(
                host
            )
        ) {
            score += 100000;
        }

        if (
            isVisible(
                host
            )
        ) {
            score += 10000;
        }

        score +=
            blanks.filter(
                isActuallyOnScreen
            ).length *
            1000;

        score +=
            expected.length *
            100;

        return {
            host,
            expected,
            blanks,
            score
        };
    }

    function getActiveDragTextHost() {
        const ranked =
            getDragTextHosts()
                .map(
                    scoreDragTextHost
                )
                .filter(
                    Boolean
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        if (
            CONFIG.debug &&
            ranked.length
        ) {
            console.log(
                "===== DRAG-TEXT HOST RANK v1.5.0 ====="
            );

            console.table(
                ranked.map(
                    (
                        item,
                        i
                    ) => ({
                        i,

                        id:
                            getHostPrimaryId(
                                item.host
                            ),

                        blanks:
                            item.blanks.length,

                        expected:
                            item.expected
                                .map(
                                    x =>
                                        x.answer
                                )
                                .join(
                                    " | "
                                ),

                        score:
                            item.score
                    })
                )
            );
        }

        return (
            ranked[0]
                ?.host ||
            null
        );
    }

    function getDragTextContext() {
        const host =
            getActiveDragTextHost();

        if (
            !host
        ) {
            return null;
        }

        const expected =
            getDragTextExpectedAnswers(
                host
            );

        const blanks =
            getDragTextBlanks(
                host
            );

        if (
            !expected.length ||
            blanks.length !==
            expected.length
        ) {
            return null;
        }

        const signature =
            getDragTextSignature(
                host
            );

        if (
            !signature
        ) {
            return null;
        }

        return {
            type:
                "drag-text",

            host,

            expected,

            blanks,

            currentId:
                getHostPrimaryId(
                    host
                ),

            title:
                norm(
                    host?.jsonQuestion
                        ?.title ||
                    ""
                ),

            signature,

            method:
                "answerCorrect+answerDataParams.order+bottom-sheet"
        };
    }

    function getDragTextPopupOptions(
        expected
    ) {
        const wantedTexts =
            new Set(
                expected
                    .map(
                        item =>
                            norm(
                                item.answer
                            )
                    )
                    .filter(
                        Boolean
                    )
            );

        if (
            !wantedTexts.size
        ) {
            return [];
        }

        const candidates =
            deepElements(
                document
            )
                .filter(
                    el => {
                        if (
                            !el ||
                            el.nodeType !==
                            1 ||
                            !isVisible(
                                el
                            )
                        ) {
                            return false;
                        }

                        const text =
                            norm(
                                el.innerText ||
                                el.textContent ||
                                ""
                            );

                        if (
                            !wantedTexts.has(
                                text
                            )
                        ) {
                            return false;
                        }

                        try {
                            const r =
                                el.getBoundingClientRect();

                            return (
                                r.top >
                                window.innerHeight *
                                0.45
                            );

                        } catch {
                            return false;
                        }
                    }
                );

        return [
            ...new Set(
                candidates.filter(
                    el => {
                        try {
                            return ![
                                ...el.children
                            ].some(
                                child =>
                                    wantedTexts.has(
                                        norm(
                                            child.innerText ||
                                            child.textContent ||
                                            ""
                                        )
                                    )
                            );

                        } catch {
                            return true;
                        }
                    }
                )
            )
        ];
    }

    async function waitDragTextPopupOptions(
        expected,
        timeout =
            CONFIG.dragTextPopupTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            const options =
                getDragTextPopupOptions(
                    expected
                );

            if (
                options.length
            ) {
                return options;
            }

            await sleep(
                80
            );
        }

        return [];
    }

    async function closeDragTextSheet(
        host
    ) {
        try {
            if (
                typeof host
                    ?.hideSelectOption ===
                "function"
            ) {
                host.hideSelectOption();
            }

        } catch {}

        await sleep(
            CONFIG
                .dragTextSheetCloseMs
        );
    }

    async function clickDragTextElement(
        el
    ) {
        if (
            !el
        ) {
            return false;
        }

        try {
            el.scrollIntoView({
                block:
                    "center",

                inline:
                    "center"
            });

        } catch {}

        await sleep(
            80
        );

        try {
            if (
                typeof el.click ===
                "function"
            ) {
                el.click();

                return true;
            }

        } catch {}

        return await realClickElement(
            el
        );
    }

    async function waitDragTextBlankValue(
        host,
        blankIndex,
        answer,
        timeout =
            CONFIG.dragTextBlankTimeoutMs
    ) {
        const wanted =
            norm(
                answer
            );

        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            const blanks =
                getDragTextBlanks(
                    host
                );

            const blank =
                blanks[
                    blankIndex
                ];

            if (
                blank &&
                norm(
                    blank.innerText ||
                    blank.textContent ||
                    ""
                ) ===
                wanted
            ) {
                return true;
            }

            await sleep(
                80
            );
        }

        return false;
    }

    async function runDragTextHandler(
        context
    ) {
        let host =
            context.host;

        const expected =
            context.expected.map(
                item => ({
                    ...item
                })
            );

        const signature =
            context.signature;

        log(
            "HANDLER drag-text v1.5.0:",
            {
                id:
                    context.currentId,

                count:
                    expected.length,

                expected:
                    expected
                        .map(
                            item =>
                                item.answer
                        )
                        .join(
                            " | "
                        ),

                method:
                    context.method
            }
        );

        if (
            CONFIG.debug
        ) {
            console.log(
                "DRAG-TEXT answerCorrect:",
                host?.answerCorrect
            );

            console.log(
                "DRAG-TEXT answerDataParams:",
                host?.answerDataParams
            );

            console.table(
                expected.map(
                    item => ({
                        blankIndex:
                            item.blankIndex,

                        originalIndex:
                            item.originalIndex,

                        popupIndex:
                            item.popupIndex,

                        answer:
                            item.answer
                    })
                )
            );
        }

        for (
            let i = 0;
            i < expected.length;
            i++
        ) {
            if (
                !host?.isConnected ||
                getDragTextSignature(
                    host
                ) !==
                signature
            ) {
                host =
                    getActiveDragTextHost();
            }

            if (
                !host ||
                getDragTextSignature(
                    host
                ) !==
                signature
            ) {
                error(
                    "drag-text: mất host hoặc signature đổi tại blank",
                    i
                );

                return false;
            }

            await closeDragTextSheet(
                host
            );

            let blanks =
                getDragTextBlanks(
                    host
                );

            if (
                blanks.length !==
                expected.length
            ) {
                error(
                    "drag-text: số blank không khớp:",
                    blanks.length,
                    "/",
                    expected.length
                );

                return false;
            }

            const answerInfo =
                expected[i];

            const blank =
                blanks[
                    answerInfo.blankIndex
                ];

            if (
                !blank
            ) {
                error(
                    "drag-text: thiếu blank",
                    answerInfo.blankIndex
                );

                return false;
            }

            const currentText =
                norm(
                    blank.innerText ||
                    blank.textContent ||
                    ""
                );

            if (
                currentText ===
                norm(
                    answerInfo.answer
                )
            ) {
                log(
                    `DRAG ${i + 1}/${expected.length}:`,
                    "đã đúng sẵn",
                    answerInfo.answer
                );

                continue;
            }

            log(
                `DRAG ${i + 1}/${expected.length}:`,
                `blank=${answerInfo.blankIndex}`,
                `original=${answerInfo.originalIndex}`,
                `popup=${answerInfo.popupIndex}`,
                `OPEN -> ${answerInfo.answer}`
            );

            const opened =
                await clickDragTextElement(
                    blank
                );

            if (
                !opened
            ) {
                error(
                    "drag-text: click blank lỗi",
                    answerInfo.blankIndex
                );

                return false;
            }

            await sleep(
                CONFIG
                    .dragTextAfterOpenMs
            );

            const popupOptions =
                await waitDragTextPopupOptions(
                    expected
                );

            if (
                !popupOptions.length
            ) {
                error(
                    "drag-text: popup không mở tại blank",
                    answerInfo.blankIndex
                );

                return false;
            }

            const wanted =
                norm(
                    answerInfo.answer
                );

            const target =
                popupOptions.find(
                    el =>
                        norm(
                            el.innerText ||
                            el.textContent ||
                            ""
                        ) ===
                        wanted
                );

            if (
                !target
            ) {
                error(
                    "drag-text: popup thiếu đáp án:",
                    answerInfo.answer,
                    popupOptions.map(
                        el =>
                            String(
                                el.innerText ||
                                el.textContent ||
                                ""
                            )
                                .replace(
                                    /\s+/g,
                                    " "
                                )
                                .trim()
                    )
                );

                return false;
            }

            log(
                "CLICK DRAG-TEXT ANSWER:",
                answerInfo.answer
            );

            const selected =
                await clickDragTextElement(
                    target
                );

            if (
                !selected
            ) {
                error(
                    "drag-text: click option lỗi:",
                    answerInfo.answer
                );

                return false;
            }

            await sleep(
                CONFIG
                    .dragTextAfterSelectMs
            );

            const verified =
                await waitDragTextBlankValue(
                    host,
                    answerInfo.blankIndex,
                    answerInfo.answer
                );

            if (
                !verified
            ) {
                error(
                    "drag-text VERIFY FAIL:",
                    {
                        blankIndex:
                            answerInfo.blankIndex,

                        answer:
                            answerInfo.answer
                    }
                );

                return false;
            }
        }

        await closeDragTextSheet(
            host
        );

        const finalBlanks =
            getDragTextBlanks(
                host
            );

        if (
            finalBlanks.length !==
            expected.length
        ) {
            error(
                "drag-text FINAL: số blank lệch"
            );

            return false;
        }

        for (
            const item
            of expected
        ) {
            const blank =
                finalBlanks[
                    item.blankIndex
                ];

            if (
                !blank ||
                norm(
                    blank.innerText ||
                    blank.textContent ||
                    ""
                ) !==
                norm(
                    item.answer
                )
            ) {
                error(
                    "drag-text FINAL VERIFY FAIL:",
                    item.blankIndex,
                    item.answer
                );

                return false;
            }
        }

        log(
            "DRAG-TEXT: đã điền đủ",
            expected.length,
            "ô"
        );

        const checked =
            await clickCheckAnswer(
                host
            );

        if (
            !checked
        ) {
            return false;
        }

        log(
            "PASS drag-text v1.5.0:",
            context.currentId ||
            "no-id"
        );

        return true;
    }

    // ============================================================
    // HANDLER 5 - TWO LIST / MATCHING BY pairID
    // ============================================================

    function twoListCleanText(
        value
    ) {
        return String(
            value || ""
        )
            .normalize("NFC")
            .replace(
                /[\u200B-\u200D\uFEFF]/g,
                ""
            )
            .replace(
                /\s+/g,
                " "
            )
            .trim();
    }

    function twoListNorm(
        value
    ) {
        const charMap = {
            "₀": "0",
            "₁": "1",
            "₂": "2",
            "₃": "3",
            "₄": "4",
            "₅": "5",
            "₆": "6",
            "₇": "7",
            "₈": "8",
            "₉": "9",
            "⁰": "0",
            "¹": "1",
            "²": "2",
            "³": "3",
            "⁴": "4",
            "⁵": "5",
            "⁶": "6",
            "⁷": "7",
            "⁸": "8",
            "⁹": "9"
        };

        return twoListCleanText(
            value
        )
            .toLowerCase()
            .replace(
                /[₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹]/g,
                c =>
                    charMap[c] ||
                    c
            )
            .replace(
                /[−–—]/g,
                "-"
            )
            .replace(
                /[^\p{L}\p{N}]+/gu,
                ""
            );
    }

    function twoListSameText(
        a,
        b
    ) {
        const A =
            twoListNorm(
                a
            );

        const B =
            twoListNorm(
                b
            );

        if (
            !A ||
            !B
        ) {
            return false;
        }

        if (
            A === B
        ) {
            return true;
        }

        if (
            Math.min(
                A.length,
                B.length
            ) < 5
        ) {
            return false;
        }

        return (
            A.includes(
                B
            ) ||
            B.includes(
                A
            )
        );
    }

    function getTwoListRoot(
        host
    ) {
        return (
            host?.shadowRoot ||
            host?.renderRoot ||
            host ||
            null
        );
    }

    function getTwoListHosts() {
        const direct =
            deepQueryAll(
                "type-two-list-mobile"
            );

        const fallback =
            direct.length
                ? []
                : deepElements(
                    document
                ).filter(
                    el =>
                        String(
                            el?.tagName ||
                            ""
                        ).toUpperCase() ===
                        "TYPE-TWO-LIST-MOBILE"
                );

        return [
            ...new Set([
                ...direct,
                ...fallback
            ])
        ];
    }

    function getTwoListQuestionJSON(
        host
    ) {
        const candidates = [
            host?.json_question_init,
            host?.jsonQuestion?.json,
            host?.jsonQuestion
        ];

        for (
            let value
            of candidates
        ) {
            if (
                value === undefined ||
                value === null
            ) {
                continue;
            }

            for (
                let i = 0;
                i < 3;
                i++
            ) {
                if (
                    typeof value !==
                    "string"
                ) {
                    break;
                }

                const parsed =
                    parseMaybeJSON(
                        value
                    );

                if (
                    parsed === value
                ) {
                    break;
                }

                value =
                    parsed;
            }

            if (
                value &&
                typeof value ===
                    "object"
            ) {
                return value;
            }
        }

        return null;
    }

    function twoListNodeText(
        node
    ) {
        if (
            node === undefined ||
            node === null
        ) {
            return "";
        }

        if (
            typeof node ===
            "string"
        ) {
            return twoListCleanText(
                node
            );
        }

        if (
            typeof node ===
            "number" ||
            typeof node ===
            "boolean"
        ) {
            return String(
                node
            );
        }

        if (
            typeof node.text ===
            "string" &&
            node.text.trim()
        ) {
            return twoListCleanText(
                node.text
            );
        }

        if (
            Array.isArray(
                node.children
            )
        ) {
            return twoListCleanText(
                node.children
                    .map(
                        twoListNodeText
                    )
                    .filter(
                        Boolean
                    )
                    .join(
                        " "
                    )
            );
        }

        return "";
    }

    function getTwoListPairs(
        host
    ) {
        const json =
            getTwoListQuestionJSON(
                host
            );

        if (
            !json
        ) {
            return [];
        }

        const entries = [];
        const seenObjects =
            new WeakSet();

        function walk(
            value,
            path = "root"
        ) {
            if (
                !value ||
                typeof value !==
                    "object"
            ) {
                return;
            }

            if (
                seenObjects.has(
                    value
                )
            ) {
                return;
            }

            seenObjects.add(
                value
            );

            if (
                !Array.isArray(
                    value
                ) &&
                value.pairID !==
                    undefined &&
                value.pairID !==
                    null &&
                String(
                    value.pairID
                ).trim()
            ) {
                const text =
                    twoListNodeText(
                        value
                    );

                if (
                    text
                ) {
                    entries.push({
                        pairID:
                            String(
                                value.pairID
                            ).trim(),

                        text,

                        path
                    });
                }
            }

            if (
                Array.isArray(
                    value
                )
            ) {
                value.forEach(
                    (
                        child,
                        i
                    ) =>
                        walk(
                            child,
                            `${path}[${i}]`
                        )
                );

                return;
            }

            for (
                const [
                    key,
                    child
                ]
                of Object.entries(
                    value
                )
            ) {
                if (
                    child &&
                    typeof child ===
                        "object"
                ) {
                    walk(
                        child,
                        `${path}.${key}`
                    );
                }
            }
        }

        walk(
            json,
            "question"
        );

        const pairMap =
            new Map();

        for (
            const entry
            of entries
        ) {
            if (
                !pairMap.has(
                    entry.pairID
                )
            ) {
                pairMap.set(
                    entry.pairID,
                    {
                        pairID:
                            entry.pairID,

                        texts:
                            [],

                        paths:
                            []
                    }
                );
            }

            const group =
                pairMap.get(
                    entry.pairID
                );

            if (
                !group.texts.some(
                    text =>
                        twoListSameText(
                            text,
                            entry.text
                        )
                )
            ) {
                group.texts.push(
                    entry.text
                );
            }

            group.paths.push(
                entry.path
            );
        }

        return [
            ...pairMap.values()
        ].filter(
            group =>
                group.texts.length >=
                2
        );
    }

    function getTwoListBlanks(
        host
    ) {
        const root =
            getTwoListRoot(
                host
            );

        if (
            !root
        ) {
            return [];
        }

        let candidates =
            deepElements(
                root
            )
                .filter(
                    el => {
                        if (
                            !el ||
                            el.nodeType !==
                                1 ||
                            !isVisible(
                                el
                            )
                        ) {
                            return false;
                        }

                        const cls =
                            String(
                                el.className ||
                                ""
                            );

                        if (
                            !/two-list/i.test(
                                cls
                            )
                        ) {
                            return false;
                        }

                        const ind =
                            Number.parseInt(
                                el.getAttribute?.(
                                    "ind"
                                ) ??
                                "-1",
                                10
                            );

                        if (
                            !Number.isInteger(
                                ind
                            ) ||
                            ind < 0
                        ) {
                            return false;
                        }

                        return (
                            /trigger|selectpoint/i.test(
                                cls
                            ) ||
                            !twoListCleanText(
                                el.innerText ||
                                el.textContent ||
                                ""
                            )
                        );
                    }
                )
                .map(
                    el => ({
                        el,

                        ind:
                            Number.parseInt(
                                el.getAttribute?.(
                                    "ind"
                                ) ??
                                "-1",
                                10
                            ),

                        rect:
                            el.getBoundingClientRect()
                    })
                );

        if (
            !candidates.length
        ) {
            candidates =
                deepElements(
                    root
                )
                    .filter(
                        el => {
                            if (
                                !el ||
                                el.nodeType !==
                                    1 ||
                                !isVisible(
                                    el
                                )
                            ) {
                                return false;
                            }

                            const cls =
                                String(
                                    el.className ||
                                    ""
                                );

                            if (
                                !/two-list/i.test(
                                    cls
                                )
                            ) {
                                return false;
                            }

                            try {
                                const r =
                                    el.getBoundingClientRect();

                                const text =
                                    twoListCleanText(
                                        el.innerText ||
                                        el.textContent ||
                                        ""
                                    );

                                return (
                                    !text &&
                                    r.width > 100 &&
                                    r.height >= 20 &&
                                    r.height <= 90
                                );

                            } catch {
                                return false;
                            }
                        }
                    )
                    .map(
                        (
                            el,
                            i
                        ) => ({
                            el,
                            ind:
                                i,
                            rect:
                                el.getBoundingClientRect()
                        })
                    );
        }

        const byInd =
            new Map();

        for (
            const item
            of candidates
        ) {
            const old =
                byInd.get(
                    item.ind
                );

            if (
                !old
            ) {
                byInd.set(
                    item.ind,
                    item
                );

                continue;
            }

            const oldArea =
                old.rect.width *
                old.rect.height;

            const newArea =
                item.rect.width *
                item.rect.height;

            if (
                newArea <=
                oldArea
            ) {
                byInd.set(
                    item.ind,
                    item
                );
            }
        }

        return [
            ...byInd.values()
        ].sort(
            (
                a,
                b
            ) =>
                a.ind -
                b.ind ||
                a.rect.top -
                b.rect.top
        );
    }

    function getTwoListRowTexts(
        host,
        blank
    ) {
        if (
            !blank
        ) {
            return [];
        }

        const root =
            getTwoListRoot(
                host
            );

        if (
            !root
        ) {
            return [];
        }

        let B =
            null;

        try {
            B =
                blank.getBoundingClientRect();

        } catch {
            return [];
        }

        const out = [];

        for (
            const el
            of deepElements(
                root
            )
        ) {
            if (
                !el ||
                el === blank ||
                blank.contains?.(
                    el
                ) ||
                !isVisible(
                    el
                )
            ) {
                continue;
            }

            let r =
                null;

            try {
                r =
                    el.getBoundingClientRect();

            } catch {
                continue;
            }

            const sameRow =
                r.bottom >=
                    B.top - 12 &&
                r.top <=
                    B.bottom + 12;

            const onLeft =
                r.right <=
                B.left + 40;

            if (
                !sameRow ||
                !onLeft
            ) {
                continue;
            }

            const text =
                twoListCleanText(
                    el.innerText ||
                    el.textContent ||
                    ""
                );

            if (
                !text ||
                text.length < 2 ||
                text.length > 300
            ) {
                continue;
            }

            out.push({
                el,
                text,
                rect:
                    r
            });
        }

        out.sort(
            (
                a,
                b
            ) =>
                (
                    B.left -
                    b.rect.right
                ) -
                (
                    B.left -
                    a.rect.right
                ) ||
                b.text.length -
                a.text.length
        );

        return out;
    }

    function scoreTwoListPairAgainstRow(
        pair,
        rowTexts
    ) {
        let best = 0;

        for (
            const candidate
            of pair.texts
        ) {
            const C =
                twoListNorm(
                    candidate
                );

            if (
                !C
            ) {
                continue;
            }

            for (
                const row
                of rowTexts
            ) {
                const R =
                    twoListNorm(
                        row.text
                    );

                if (
                    !R
                ) {
                    continue;
                }

                if (
                    C === R
                ) {
                    best =
                        Math.max(
                            best,
                            10000
                        );

                    continue;
                }

                if (
                    C.length >= 5 &&
                    R.length >= 5 &&
                    (
                        C.includes(
                            R
                        ) ||
                        R.includes(
                            C
                        )
                    )
                ) {
                    best =
                        Math.max(
                            best,
                            5000 +
                            Math.min(
                                C.length,
                                R.length
                            )
                        );
                }
            }
        }

        return best;
    }

    function resolveTwoListPairForBlank(
        host,
        blankInfo,
        pairs,
        usedPairIDs = new Set()
    ) {
        if (
            !blankInfo?.el
        ) {
            return null;
        }

        const rowTexts =
            getTwoListRowTexts(
                host,
                blankInfo.el
            );

        const available =
            pairs.filter(
                pair =>
                    !usedPairIDs.has(
                        pair.pairID
                    )
            );

        const ranked =
            available
                .map(
                    pair => ({
                        pair,

                        score:
                            scoreTwoListPairAgainstRow(
                                pair,
                                rowTexts
                            )
                    })
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        if (
            ranked[0]?.score > 0
        ) {
            return {
                ...ranked[0],

                rowTexts:
                    rowTexts.map(
                        item =>
                            item.text
                    )
            };
        }

        if (
            available.length === 1
        ) {
            return {
                pair:
                    available[0],

                score:
                    0,

                rowTexts:
                    rowTexts.map(
                        item =>
                            item.text
                    )
            };
        }

        return null;
    }

    function getTwoListMappings(
        host
    ) {
        const pairs =
            getTwoListPairs(
                host
            );

        const blanks =
            getTwoListBlanks(
                host
            );

        if (
            !pairs.length ||
            !blanks.length ||
            pairs.length !==
                blanks.length
        ) {
            return [];
        }

        const used =
            new Set();

        const mappings = [];

        for (
            const blank
            of blanks
        ) {
            const resolved =
                resolveTwoListPairForBlank(
                    host,
                    blank,
                    pairs,
                    used
                );

            if (
                !resolved
            ) {
                return [];
            }

            used.add(
                resolved.pair.pairID
            );

            mappings.push({
                ind:
                    blank.ind,

                pairID:
                    resolved.pair.pairID,

                pairTexts:
                    resolved.pair.texts.slice(),

                rowTexts:
                    resolved.rowTexts.slice(),

                score:
                    resolved.score
            });
        }

        mappings.sort(
            (
                a,
                b
            ) =>
                a.ind -
                b.ind
        );

        return mappings;
    }

    function getTwoListSignature(
        host
    ) {
        const mappings =
            getTwoListMappings(
                host
            );

        if (
            !mappings.length
        ) {
            return "";
        }

        return mappings
            .map(
                mapping =>
                    `${mapping.ind}:${mapping.pairID}`
            )
            .join(
                ","
            );
    }

    function scoreTwoListHost(
        host
    ) {
        if (
            !host ||
            !host.isConnected
        ) {
            return null;
        }

        const pairs =
            getTwoListPairs(
                host
            );

        const blanks =
            getTwoListBlanks(
                host
            );

        if (
            !pairs.length ||
            !blanks.length ||
            pairs.length !==
                blanks.length
        ) {
            return null;
        }

        const mappings =
            getTwoListMappings(
                host
            );

        if (
            mappings.length !==
            blanks.length
        ) {
            return null;
        }

        let score = 0;

        if (
            String(
                host.tagName ||
                ""
            ).toUpperCase() ===
            "TYPE-TWO-LIST-MOBILE"
        ) {
            score += 1000000;
        }

        if (
            isActuallyOnScreen(
                host
            )
        ) {
            score += 100000;
        }

        if (
            isVisible(
                host
            )
        ) {
            score += 10000;
        }

        score +=
            mappings.reduce(
                (
                    sum,
                    item
                ) =>
                    sum +
                    Math.min(
                        item.score,
                        10000
                    ),
                0
            );

        score +=
            blanks.length *
            100;

        return {
            host,
            pairs,
            blanks,
            mappings,
            score
        };
    }

    function getActiveTwoListHost() {
        const ranked =
            getTwoListHosts()
                .map(
                    scoreTwoListHost
                )
                .filter(
                    Boolean
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        if (
            CONFIG.debug &&
            ranked.length
        ) {
            console.log(
                "===== TWO-LIST HOST RANK v1.5.0 ====="
            );

            console.table(
                ranked.map(
                    (
                        item,
                        i
                    ) => ({
                        i,

                        id:
                            getHostPrimaryId(
                                item.host
                            ),

                        blanks:
                            item.blanks.length,

                        pairs:
                            item.pairs.length,

                        mappings:
                            item.mappings
                                .map(
                                    x =>
                                        `${x.ind}>${x.pairID}`
                                )
                                .join(
                                    " | "
                                ),

                        score:
                            item.score
                    })
                )
            );
        }

        return (
            ranked[0]
                ?.host ||
            null
        );
    }

    function getTwoListContext() {
        const host =
            getActiveTwoListHost();

        if (
            !host
        ) {
            return null;
        }

        const mappings =
            getTwoListMappings(
                host
            );

        if (
            !mappings.length
        ) {
            return null;
        }

        const signature =
            mappings
                .map(
                    mapping =>
                        `${mapping.ind}:${mapping.pairID}`
                )
                .join(
                    ","
                );

        return {
            type:
                "two-list",

            host,

            mappings,

            currentId:
                getHostPrimaryId(
                    host
                ),

            title:
                norm(
                    host?.jsonQuestion
                        ?.title ||
                    ""
                ),

            signature,

            method:
                "json_question_init pairID + row-match + active-bottom-sheet + STRICT data-id=pairID/userAnswer"
        };
    }

    function getTwoListUserAnswerValue(
        host,
        ind
    ) {
        let userAnswer =
            parseMaybeJSON(
                host?.userAnswer
            );

        if (
            userAnswer === undefined ||
            userAnswer === null
        ) {
            return "";
        }

        try {
            if (
                userAnswer instanceof Map
            ) {
                return String(
                    userAnswer.get(
                        ind
                    ) ??
                    userAnswer.get(
                        String(
                            ind
                        )
                    ) ??
                    ""
                );
            }

        } catch {}

        if (
            Array.isArray(
                userAnswer
            ) ||
            typeof userAnswer ===
                "object"
        ) {
            return String(
                userAnswer[ind] ??
                userAnswer[
                    String(
                        ind
                    )
                ] ??
                ""
            );
        }

        return "";
    }

    function getTwoListOptionDataId(
        el
    ) {
        if (
            !el
        ) {
            return "";
        }

        const nodes = [];

        try {
            nodes.push(
                el
            );

            const closest =
                el.closest?.(
                    ".select-option-item,[data-id],[data-value],[value]"
                );

            if (
                closest &&
                closest !== el
            ) {
                nodes.push(
                    closest
                );
            }

            nodes.push(
                ...el.querySelectorAll?.(
                    "[data-id],[data-value],[value]"
                ) ||
                []
            );

        } catch {}

        for (
            const node
            of nodes
        ) {
            const candidates = [
                node?.getAttribute?.(
                    "data-id"
                ),
                node?.dataset?.id,
                node?.getAttribute?.(
                    "data-value"
                ),
                node?.dataset?.value,
                node?.getAttribute?.(
                    "value"
                )
            ];

            for (
                const value
                of candidates
            ) {
                const id =
                    String(
                        value ??
                        ""
                    ).trim();

                if (
                    id
                ) {
                    return id;
                }
            }
        }

        return "";
    }

    function getTwoListBlankDisplayText(
        host,
        ind
    ) {
        const blank =
            getTwoListBlanks(
                host
            ).find(
                item =>
                    item.ind ===
                    ind
            );

        if (
            !blank?.el
        ) {
            return "";
        }

        return twoListCleanText(
            blank.el.innerText ||
            blank.el.textContent ||
            ""
        );
    }

    function isTwoListMappingSatisfied(
        host,
        mapping
    ) {
        if (
            !host ||
            !mapping
        ) {
            return false;
        }

        /*
         * TWO-LIST STRICT:
         * OLM lưu userAnswer[ind] bằng data-id/pairID của đáp án phải.
         * Vì vậy KHÔNG được chấp nhận data-id của option vừa click nếu nó
         * khác mapping.pairID. v1.4.10 đã nới verify quá rộng nên có thể
         * coi một lựa chọn sai là đúng rồi chuyển sang hàng tiếp theo.
         */
        const current =
            getTwoListUserAnswerValue(
                host,
                mapping.ind
            );

        const wanted =
            String(
                mapping.pairID ??
                ""
            ).trim();

        return (
            !!wanted &&
            current === wanted
        );
    }

    async function waitTwoListUserAnswer(
        host,
        mapping,
        timeout =
            CONFIG.twoListVerifyTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            if (
                isTwoListMappingSatisfied(
                    host,
                    mapping
                )
            ) {
                return true;
            }

            await sleep(
                80
            );
        }

        return false;
    }

    async function closeTwoListSheet(
        host
    ) {
        try {
            if (
                typeof host
                    ?.hideSelectOption ===
                "function"
            ) {
                host.hideSelectOption();
            }

        } catch {}

        await sleep(
            CONFIG
                .twoListSheetCloseMs
        );
    }

    async function clickTwoListElement(
        el
    ) {
        if (
            !el
        ) {
            return false;
        }

        try {
            el.scrollIntoView({
                block:
                    "center",

                inline:
                    "center"
            });

        } catch {}

        await sleep(
            80
        );

        try {
            if (
                typeof el.click ===
                "function"
            ) {
                el.click();

                return true;
            }

        } catch {}

        return await realClickElement(
            el
        );
    }

    function isTwoListPopupElementActive(
        el
    ) {
        if (
            !el ||
            !isActuallyOnScreen(
                el
            )
        ) {
            return false;
        }

        try {
            const rect =
                el.getBoundingClientRect();

            if (
                rect.bottom <= 0 ||
                rect.right <= 0 ||
                rect.top >= window.innerHeight ||
                rect.left >= window.innerWidth
            ) {
                return false;
            }
        } catch {
            return false;
        }

        /*
         * Kiểm tra cả chuỗi ancestor, kể cả đi xuyên ShadowRoot -> host.
         * OLM có thể giữ sheet cũ trong DOM; node con vẫn width/height > 0
         * nhưng parent đã bị ẩn / pointer-events:none.
         */
        let node = el;
        const seen = new Set();

        while (
            node &&
            !seen.has(
                node
            )
        ) {
            seen.add(
                node
            );

            if (
                node.nodeType === 1
            ) {
                try {
                    const style =
                        getComputedStyle(
                            node
                        );

                    if (
                        style.display === "none" ||
                        style.visibility === "hidden" ||
                        style.opacity === "0" ||
                        style.pointerEvents === "none" ||
                        node.hidden === true ||
                        node.getAttribute?.(
                            "aria-hidden"
                        ) === "true"
                    ) {
                        return false;
                    }
                } catch {}
            }

            if (
                node.parentElement
            ) {
                node =
                    node.parentElement;

                continue;
            }

            try {
                const root =
                    node.getRootNode?.();

                if (
                    root &&
                    root.host
                ) {
                    node =
                        root.host;

                    continue;
                }
            } catch {}

            break;
        }

        return true;
    }

    function getTwoListPopupCandidates(
        host
    ) {
        const root =
            getTwoListRoot(
                host
            );

        const local =
            root
                ? deepQueryAll(
                    ".select-option-item",
                    root
                )
                : [];

        const global =
            deepQueryAll(
                ".select-option-item"
            );

        let candidates = [
            ...new Set([
                ...local,
                ...global
            ])
        ]
            .filter(
                isTwoListPopupElementActive
            );

        /*
         * Nếu component đổi markup, fallback chỉ lấy node thật sự nằm
         * trong phần dưới viewport và đang tương tác được.
         */
        if (
            !candidates.length
        ) {
            candidates =
                deepElements(
                    document
                )
                    .filter(
                        el => {
                            if (
                                !el ||
                                el.nodeType !== 1 ||
                                !isTwoListPopupElementActive(
                                    el
                                )
                            ) {
                                return false;
                            }

                            const text =
                                twoListCleanText(
                                    el.innerText ||
                                    el.textContent ||
                                    ""
                                );

                            if (
                                !text
                            ) {
                                return false;
                            }

                            try {
                                const r =
                                    el.getBoundingClientRect();

                                return (
                                    r.top >
                                    window.innerHeight *
                                    0.45
                                );
                            } catch {
                                return false;
                            }
                        }
                    );
        }

        const normalized = [];
        const seen = new Set();

        for (
            const el
            of candidates
        ) {
            let item = el;

            try {
                item =
                    el.closest?.(
                        ".select-option-item"
                    ) ||
                    el;
            } catch {}

            if (
                !item ||
                seen.has(
                    item
                ) ||
                !isTwoListPopupElementActive(
                    item
                )
            ) {
                continue;
            }

            seen.add(
                item
            );

            normalized.push(
                item
            );
        }

        normalized.sort(
            (
                a,
                b
            ) => {
                const A =
                    a.getBoundingClientRect();

                const B =
                    b.getBoundingClientRect();

                return (
                    A.top -
                    B.top ||
                    A.left -
                    B.left
                );
            }
        );

        return normalized;
    }

    function getTwoListPopupSnapshot(
        host
    ) {
        return getTwoListPopupCandidates(
            host
        )
            .map(
                el => ({
                    el,

                    text:
                        twoListCleanText(
                            el.innerText ||
                            el.textContent ||
                            ""
                        ),

                    dataId:
                        getTwoListOptionDataId(
                            el
                        )
                })
            )
            .filter(
                item =>
                    !!item.text
            );
    }

    function findTwoListPopupTarget(
        host,
        mapping
    ) {
        const items =
            getTwoListPopupSnapshot(
                host
            );

        const wantedId =
            String(
                mapping?.pairID ??
                ""
            ).trim();

        /*
         * Ưu tiên tuyệt đối data-id === pairID.
         * Đây chính là giá trị OLM lưu vào userAnswer[ind].
         */
        if (
            wantedId
        ) {
            const exact =
                items.find(
                    item =>
                        item.dataId ===
                        wantedId
                );

            if (
                exact
            ) {
                return {
                    ...exact,
                    method:
                        "data-id=pairID"
                };
            }
        }

        const hasAnyDataId =
            items.some(
                item =>
                    !!item.dataId
            );

        /*
         * Nếu sheet hiện tại có data-id mà không có pairID cần tìm,
         * TUYỆT ĐỐI không fallback text. Nếu fallback text ở đây, một
         * đáp án của hàng khác có thể bị click (đúng lỗi v1.4.10).
         */
        if (
            hasAnyDataId
        ) {
            return null;
        }

        /*
         * Chỉ fallback text cho layout cũ thật sự không có data-id.
         */
        const pairTexts =
            mapping?.pairTexts ||
            [];

        const match =
            items.find(
                item =>
                    pairTexts.some(
                        candidate =>
                            twoListSameText(
                                candidate,
                                item.text
                            )
                    )
            );

        if (
            !match
        ) {
            return null;
        }

        return {
            ...match,
            method:
                "text-fallback-no-data-id"
        };
    }

    async function waitTwoListPopupTarget(
        host,
        mapping,
        timeout =
            CONFIG.twoListPopupTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            const target =
                findTwoListPopupTarget(
                    host,
                    mapping
                );

            if (
                target
            ) {
                return target;
            }

            await sleep(
                80
            );
        }

        if (
            CONFIG.debug
        ) {
            console.log(
                "===== TWO-LIST ACTIVE POPUP v1.5.0 ====="
            );

            console.table(
                getTwoListPopupSnapshot(
                    host
                ).map(
                    item => ({
                        text:
                            item.text,

                        dataId:
                            item.dataId
                    })
                )
            );
        }

        return null;
    }

    async function runTwoListHandler(
        context
    ) {
        let host =
            context.host;

        const expected =
            context.mappings.map(
                mapping => ({
                    ind:
                        mapping.ind,

                    pairID:
                        mapping.pairID,

                    pairTexts:
                        mapping.pairTexts.slice(),

                    rowTexts:
                        mapping.rowTexts.slice(),

                    score:
                        mapping.score
                })
            );

        const signature =
            context.signature;

        log(
            "HANDLER two-list v1.5.0:",
            {
                id:
                    context.currentId,

                count:
                    expected.length,

                method:
                    context.method
            }
        );

        if (
            CONFIG.debug
        ) {
            console.table(
                expected.map(
                    mapping => ({
                        ind:
                            mapping.ind,

                        pairID:
                            mapping.pairID,

                        pairTexts:
                            mapping.pairTexts
                                .join(
                                    " <=> "
                                ),

                        rowTexts:
                            mapping.rowTexts
                                .join(
                                    " | "
                                ),

                        score:
                            mapping.score
                    })
                )
            );
        }

        for (
            let i = 0;
            i < expected.length;
            i++
        ) {
            if (
                !host?.isConnected ||
                getTwoListSignature(
                    host
                ) !==
                signature
            ) {
                host =
                    getActiveTwoListHost();
            }

            if (
                !host ||
                getTwoListSignature(
                    host
                ) !==
                signature
            ) {
                error(
                    "two-list: mất host hoặc signature đổi tại row",
                    i
                );

                return false;
            }

            const mapping =
                expected[i];

            if (
                isTwoListMappingSatisfied(
                    host,
                    mapping
                )
            ) {
                log(
                    `TWO-LIST ${i + 1}/${expected.length}:`,
                    "đã đúng sẵn",
                    mapping.pairID,
                    "stored=",
                    getTwoListUserAnswerValue(
                        host,
                        mapping.ind
                    )
                );

                continue;
            }

            await closeTwoListSheet(
                host
            );

            const blanks =
                getTwoListBlanks(
                    host
                );

            const blank =
                blanks.find(
                    item =>
                        item.ind ===
                        mapping.ind
                );

            if (
                !blank
            ) {
                error(
                    "two-list: thiếu blank ind",
                    mapping.ind
                );

                return false;
            }

            log(
                `TWO-LIST ${i + 1}/${expected.length}:`,
                `ind=${mapping.ind}`,
                `pairID=${mapping.pairID}`,
                "OPEN"
            );

            const opened =
                await clickTwoListElement(
                    blank.el
                );

            if (
                !opened
            ) {
                error(
                    "two-list: click blank lỗi",
                    mapping.ind
                );

                return false;
            }

            await sleep(
                CONFIG
                    .twoListAfterOpenMs
            );

            const target =
                await waitTwoListPopupTarget(
                    host,
                    mapping
                );

            if (
                !target
            ) {
                error(
                    "two-list: không tìm thấy option cùng pairID:",
                    mapping.pairID,
                    mapping.pairTexts
                );

                return false;
            }

            const targetDataId =
                String(
                    target.dataId ||
                    ""
                ).trim();

            if (
                targetDataId &&
                targetDataId !==
                String(
                    mapping.pairID
                )
            ) {
                error(
                    "two-list: chặn click option sai pairID:",
                    {
                        ind:
                            mapping.ind,

                        wantedPairID:
                            mapping.pairID,

                        targetDataId,

                        targetText:
                            target.text
                    }
                );

                return false;
            }

            log(
                "CLICK TWO-LIST ANSWER:",
                target.text,
                "PAIR:",
                mapping.pairID,
                "DATA-ID:",
                targetDataId ||
                "(none)",
                "METHOD:",
                target.method ||
                "unknown"
            );

            const clicked =
                await clickTwoListElement(
                    target.el
                );

            if (
                !clicked
            ) {
                error(
                    "two-list: click option lỗi:",
                    target.text
                );

                return false;
            }

            await sleep(
                CONFIG
                    .twoListAfterSelectMs
            );

            const verified =
                await waitTwoListUserAnswer(
                    host,
                    mapping
                );

            if (
                !verified
            ) {
                error(
                    "two-list VERIFY FAIL:",
                    {
                        ind:
                            mapping.ind,

                        pairID:
                            mapping.pairID,

                        wantedPairID:
                            mapping.pairID,

                        clickedDataId:
                            targetDataId ||
                            "",

                        current:
                            getTwoListUserAnswerValue(
                                host,
                                mapping.ind
                            ),

                        blankText:
                            getTwoListBlankDisplayText(
                                host,
                                mapping.ind
                            )
                    }
                );

                return false;
            }
        }

        await closeTwoListSheet(
            host
        );

        for (
            const mapping
            of expected
        ) {
            if (
                !isTwoListMappingSatisfied(
                    host,
                    mapping
                )
            ) {
                error(
                    "two-list FINAL VERIFY FAIL:",
                    {
                        ind:
                            mapping.ind,

                        pairID:
                            mapping.pairID,

                        wantedPairID:
                            mapping.pairID,

                        current:
                            getTwoListUserAnswerValue(
                                host,
                                mapping.ind
                            ),

                        blankText:
                            getTwoListBlankDisplayText(
                                host,
                                mapping.ind
                            )
                    }
                );

                return false;
            }
        }

        log(
            "TWO-LIST: đã ghép đủ",
            expected.length,
            "cặp theo pairID"
        );

        const checked =
            await clickCheckAnswer(
                host
            );

        if (
            !checked
        ) {
            return false;
        }

        log(
            "PASS two-list v1.5.0:",
            context.currentId ||
            "no-id"
        );

        return true;
    }



    // ============================================================
    // HANDLER 6 - FILL ME / TYPE ANSWER
    // ============================================================

    function getFillMeRoot(
        host
    ) {
        return (
            host?.shadowRoot ||
            host?.renderRoot ||
            host ||
            null
        );
    }

    function getFillMeHosts() {
        const direct =
            deepQueryAll(
                "type-fill-me-mobile"
            );

        const fallback =
            direct.length
                ? []
                : deepElements(
                    document
                ).filter(
                    el =>
                        String(
                            el?.tagName ||
                            ""
                        ).toUpperCase() ===
                        "TYPE-FILL-ME-MOBILE"
                );

        return [
            ...new Set([
                ...direct,
                ...fallback
            ])
        ];
    }

    function fillMeScalarText(
        value
    ) {
        if (
            value === undefined ||
            value === null
        ) {
            return "";
        }

        if (
            typeof value ===
                "string" ||
            typeof value ===
                "number" ||
            typeof value ===
                "boolean"
        ) {
            return String(
                value
            )
                .replace(
                    /\u00a0/g,
                    " "
                )
                .trim();
        }

        if (
            typeof value ===
            "object"
        ) {
            for (
                const key
                of [
                    "answer",
                    "value",
                    "text"
                ]
            ) {
                const text =
                    fillMeScalarText(
                        value?.[key]
                    );

                if (
                    text
                ) {
                    return text;
                }
            }
        }

        return "";
    }

    function getFillMeAlternatives(
        value
    ) {
        value =
            parseMaybeJSON(
                value
            );

        const out = [];

        function push(
            item
        ) {
            item =
                parseMaybeJSON(
                    item
                );

            if (
                Array.isArray(
                    item
                )
            ) {
                item.forEach(
                    push
                );

                return;
            }

            const text =
                fillMeScalarText(
                    item
                );

            if (
                text &&
                !out.includes(
                    text
                )
            ) {
                out.push(
                    text
                );
            }
        }

        push(
            value
        );

        return out;
    }

    function getFillMeRawCorrectAnswer(
        host
    ) {
        const candidates = [
            host?.correctAnswer,
            host?.jsonQuestion
                ?.correctAnswer,
            host?.json_question_init
                ?.correctAnswer
        ];

        for (
            let value
            of candidates
        ) {
            value =
                parseMaybeJSON(
                    value
                );

            if (
                value !== undefined &&
                value !== null &&
                value !== ""
            ) {
                return value;
            }
        }

        return null;
    }

    function resolveFillMeInputIndex(
        host,
        input,
        fallbackIndex = 0
    ) {
        if (
            !input
        ) {
            return -1;
        }

        const attrs = [
            input.getAttribute?.(
                "ind"
            ),
            input.getAttribute?.(
                "data-ind"
            ),
            input.getAttribute?.(
                "data-index"
            )
        ];

        for (
            const raw
            of attrs
        ) {
            const index =
                Number.parseInt(
                    raw ??
                    "",
                    10
                );

            if (
                Number.isInteger(
                    index
                ) &&
                index >= 0
            ) {
                return index;
            }
        }

        try {
            if (
                typeof host
                    ?.resolveFillMeInputIndex ===
                "function"
            ) {
                const index =
                    Number(
                        host.resolveFillMeInputIndex(
                            input
                        )
                    );

                if (
                    Number.isInteger(
                        index
                    ) &&
                    index >= 0
                ) {
                    return index;
                }
            }

        } catch {}

        return fallbackIndex;
    }

    function getFillMeInputs(
        host
    ) {
        const root =
            getFillMeRoot(
                host
            );

        if (
            !root?.querySelectorAll
        ) {
            return [];
        }

        let inputs =
            deepQueryAll(
                "input, textarea",
                root
            ).filter(
                el => {
                    if (
                        !el ||
                        !isVisible(
                            el
                        )
                    ) {
                        return false;
                    }

                    const tag =
                        String(
                            el.tagName ||
                            ""
                        ).toUpperCase();

                    const type =
                        String(
                            el.getAttribute?.(
                                "type"
                            ) ||
                            "text"
                        ).toLowerCase();

                    if (
                        tag ===
                        "TEXTAREA"
                    ) {
                        return true;
                    }

                    return [
                        "text",
                        "number",
                        "tel",
                        "search",
                        ""
                    ].includes(
                        type
                    );
                }
            );

        if (
            !inputs.length
        ) {
            return [];
        }

        const mapped =
            inputs.map(
                (
                    input,
                    orderIndex
                ) => ({
                    input,
                    index:
                        resolveFillMeInputIndex(
                            host,
                            input,
                            orderIndex
                        )
                })
            );

        const byIndex =
            new Map();

        for (
            const item
            of mapped
        ) {
            const old =
                byIndex.get(
                    item.index
                );

            if (
                !old
            ) {
                byIndex.set(
                    item.index,
                    item
                );

                continue;
            }

            if (
                isActuallyOnScreen(
                    item.input
                ) &&
                !isActuallyOnScreen(
                    old.input
                )
            ) {
                byIndex.set(
                    item.index,
                    item
                );
            }
        }

        return [
            ...byIndex.values()
        ].sort(
            (
                a,
                b
            ) =>
                a.index -
                b.index
        );
    }

    function getFillMeCorrectAnswers(
        host,
        inputCount = null
    ) {
        let raw =
            getFillMeRawCorrectAnswer(
                host
            );

        if (
            raw === null
        ) {
            return [];
        }

        raw =
            parseMaybeJSON(
                raw
            );

        if (
            !Array.isArray(
                raw
            )
        ) {
            raw = [
                raw
            ];
        }

        /*
         * Với 1 ô, OLM đôi khi có thể trả nhiều đáp án tương đương.
         * Khi đó coi toàn bộ mảng là alternatives của cùng một input.
         */
        if (
            inputCount === 1 &&
            raw.length > 1 &&
            raw.every(
                item =>
                    !Array.isArray(
                        item
                    )
            )
        ) {
            const alternatives =
                getFillMeAlternatives(
                    raw
                );

            if (
                !alternatives.length
            ) {
                return [];
            }

            return [{
                index:
                    0,

                answer:
                    alternatives[0],

                alternatives
            }];
        }

        const answers =
            raw.map(
                (
                    item,
                    index
                ) => {
                    const alternatives =
                        getFillMeAlternatives(
                            item
                        );

                    return {
                        index,

                        answer:
                            alternatives[0] ||
                            "",

                        alternatives
                    };
                }
            ).filter(
                item =>
                    !!item.answer
            );

        if (
            inputCount !== null &&
            answers.length !==
                inputCount
        ) {
            return [];
        }

        return answers;
    }

    function fillMeSameValue(
        a,
        b
    ) {
        const A =
            String(
                a ??
                ""
            )
                .replace(
                    /\u00a0/g,
                    " "
                )
                .trim();

        const B =
            String(
                b ??
                ""
            )
                .replace(
                    /\u00a0/g,
                    " "
                )
                .trim();

        return (
            A === B ||
            norm(
                A
            ) ===
            norm(
                B
            )
        );
    }

    function fillMeMatchesAny(
        value,
        alternatives
    ) {
        return (
            alternatives ||
            []
        ).some(
            answer =>
                fillMeSameValue(
                    value,
                    answer
                )
        );
    }

    function getFillMeUserAnswerContainer(
        host
    ) {
        const candidates = [];

        try {
            if (
                typeof host
                    ?.getUserAnswer ===
                "function"
            ) {
                candidates.push(
                    host.getUserAnswer()
                );
            }

        } catch {}

        candidates.push(
            host?.userAnswer
        );

        for (
            let value
            of candidates
        ) {
            value =
                parseMaybeJSON(
                    value
                );

            if (
                value !== undefined &&
                value !== null
            ) {
                return value;
            }
        }

        return null;
    }

    function getFillMeUserAnswerValue(
        host,
        index
    ) {
        const userAnswer =
            getFillMeUserAnswerContainer(
                host
            );

        if (
            userAnswer === undefined ||
            userAnswer === null
        ) {
            return "";
        }

        try {
            if (
                userAnswer instanceof Map
            ) {
                return String(
                    userAnswer.get(
                        index
                    ) ??
                    userAnswer.get(
                        String(
                            index
                        )
                    ) ??
                    ""
                );
            }

        } catch {}

        if (
            Array.isArray(
                userAnswer
            ) ||
            typeof userAnswer ===
                "object"
        ) {
            return String(
                userAnswer[
                    index
                ] ??
                userAnswer[
                    String(
                        index
                    )
                ] ??
                ""
            );
        }

        if (
            index === 0
        ) {
            return String(
                userAnswer
            );
        }

        return "";
    }

    function setFillMeNativeValue(
        input,
        value
    ) {
        if (
            !input
        ) {
            return false;
        }

        const text =
            String(
                value ??
                ""
            );

        try {
            const tag =
                String(
                    input.tagName ||
                    ""
                ).toUpperCase();

            const proto =
                tag ===
                "TEXTAREA"
                    ? HTMLTextAreaElement
                        .prototype
                    : HTMLInputElement
                        .prototype;

            const setter =
                Object.getOwnPropertyDescriptor(
                    proto,
                    "value"
                )?.set;

            if (
                setter
            ) {
                setter.call(
                    input,
                    text
                );

            } else {
                input.value =
                    text;
            }

            return true;

        } catch {
            try {
                input.value =
                    text;

                return true;

            } catch {
                return false;
            }
        }
    }

    function makeFillMeChangePayload(
        input
    ) {
        return {
            currentTarget:
                input,

            target:
                input,

            type:
                "change",

            preventDefault() {},

            stopPropagation() {}
        };
    }

    async function notifyFillMeChange(
        host,
        input
    ) {
        let calledInternal =
            false;

        try {
            if (
                typeof host
                    ?.onChange ===
                "function"
            ) {
                host.onChange.call(
                    host,
                    makeFillMeChangePayload(
                        input
                    )
                );

                calledInternal =
                    true;
            }

        } catch (
            e
        ) {
            warn(
                "fill-me host.onChange lỗi:",
                e
            );
        }

        /*
         * onChange nội bộ là bước quan trọng đã test trực tiếp.
         * Event DOM chỉ là fallback để giữ tương thích nếu OLM đổi implementation.
         */
        if (
            !calledInternal
        ) {
            try {
                input.dispatchEvent(
                    new Event(
                        "input",
                        {
                            bubbles:
                                true,
                            composed:
                                true
                        }
                    )
                );

                input.dispatchEvent(
                    new Event(
                        "change",
                        {
                            bubbles:
                                true,
                            composed:
                                true
                        }
                    )
                );

            } catch {}
        }

        await sleep(
            CONFIG
                .fillMeAfterInputMs
        );
    }

    async function waitFillMeCommitted(
        host,
        inputIndex,
        alternatives,
        timeout =
            CONFIG.fillMeVerifyTimeoutMs
    ) {
        const end =
            Date.now() +
            timeout;

        while (
            Date.now() <
            end
        ) {
            const inputs =
                getFillMeInputs(
                    host
                );

            const inputInfo =
                inputs.find(
                    item =>
                        item.index ===
                        inputIndex
                );

            const inputValue =
                String(
                    inputInfo?.input
                        ?.value ??
                    ""
                );

            const stateValue =
                getFillMeUserAnswerValue(
                    host,
                    inputIndex
                );

            if (
                fillMeMatchesAny(
                    inputValue,
                    alternatives
                ) &&
                fillMeMatchesAny(
                    stateValue,
                    alternatives
                )
            ) {
                return true;
            }

            await sleep(
                80
            );
        }

        return false;
    }

    async function commitFillMeAnswer(
        host,
        inputInfo,
        answerInfo
    ) {
        const input =
            inputInfo?.input;

        if (
            !input
        ) {
            return false;
        }

        const answer =
            answerInfo.answer;

        try {
            input.focus();
        } catch {}

        if (
            !setFillMeNativeValue(
                input,
                answer
            )
        ) {
            return false;
        }

        await notifyFillMeChange(
            host,
            input
        );

        let committed =
            await waitFillMeCommitted(
                host,
                inputInfo.index,
                answerInfo.alternatives
            );

        if (
            !committed
        ) {
            /*
             * Fallback lần 2: phát event thật sau khi set lại value.
             * Không dùng nếu onChange nội bộ đã nhận ngay.
             */
            setFillMeNativeValue(
                input,
                answer
            );

            try {
                input.dispatchEvent(
                    new Event(
                        "input",
                        {
                            bubbles:
                                true,
                            composed:
                                true
                        }
                    )
                );

                input.dispatchEvent(
                    new Event(
                        "change",
                        {
                            bubbles:
                                true,
                            composed:
                                true
                        }
                    )
                );

            } catch {}

            try {
                if (
                    typeof host
                        ?.onChange ===
                    "function"
                ) {
                    host.onChange.call(
                        host,
                        makeFillMeChangePayload(
                            input
                        )
                    );
                }

            } catch {}

            committed =
                await waitFillMeCommitted(
                    host,
                    inputInfo.index,
                    answerInfo.alternatives
                );
        }

        try {
            input.blur();
        } catch {}

        await sleep(
            CONFIG
                .fillMeBlurAfterInputMs
        );

        return committed;
    }

    function getFillMeSignature(
        host
    ) {
        const inputs =
            getFillMeInputs(
                host
            );

        const answers =
            getFillMeCorrectAnswers(
                host,
                inputs.length
            );

        if (
            !inputs.length ||
            answers.length !==
                inputs.length
        ) {
            return "";
        }

        return answers
            .map(
                item =>
                    `${item.index}:${item.alternatives.map(norm).join("~")}`
            )
            .join(
                "|"
            );
    }

    function scoreFillMeHost(
        host
    ) {
        if (
            !host ||
            !host.isConnected
        ) {
            return null;
        }

        const inputs =
            getFillMeInputs(
                host
            );

        if (
            !inputs.length
        ) {
            return null;
        }

        const answers =
            getFillMeCorrectAnswers(
                host,
                inputs.length
            );

        if (
            answers.length !==
            inputs.length
        ) {
            return null;
        }

        let score = 0;

        if (
            String(
                host.tagName ||
                ""
            ).toUpperCase() ===
            "TYPE-FILL-ME-MOBILE"
        ) {
            score += 1000000;
        }

        if (
            typeof host
                ?.onChange ===
            "function"
        ) {
            score += 200000;
        }

        if (
            typeof host
                ?.getUserAnswer ===
            "function"
        ) {
            score += 100000;
        }

        if (
            isActuallyOnScreen(
                host
            )
        ) {
            score += 50000;
        }

        if (
            isVisible(
                host
            )
        ) {
            score += 10000;
        }

        score +=
            inputs.filter(
                item =>
                    isActuallyOnScreen(
                        item.input
                    )
            ).length *
            1000;

        score +=
            answers.length *
            100;

        return {
            host,
            inputs,
            answers,
            score
        };
    }

    function getActiveFillMeHost() {
        const ranked =
            getFillMeHosts()
                .map(
                    scoreFillMeHost
                )
                .filter(
                    Boolean
                )
                .sort(
                    (
                        a,
                        b
                    ) =>
                        b.score -
                        a.score
                );

        if (
            CONFIG.debug &&
            ranked.length
        ) {
            console.log(
                "===== FILL-ME HOST RANK v1.5.0 ====="
            );

            console.table(
                ranked.map(
                    (
                        item,
                        i
                    ) => ({
                        i,

                        id:
                            getHostPrimaryId(
                                item.host
                            ),

                        inputs:
                            item.inputs.length,

                        answers:
                            item.answers
                                .map(
                                    x =>
                                        x.answer
                                )
                                .join(
                                    " | "
                                ),

                        onChange:
                            typeof item.host
                                ?.onChange ===
                            "function",

                        score:
                            item.score
                    })
                )
            );
        }

        return (
            ranked[0]
                ?.host ||
            null
        );
    }

    function getFillMeContext() {
        const host =
            getActiveFillMeHost();

        if (
            !host
        ) {
            return null;
        }

        const inputs =
            getFillMeInputs(
                host
            );

        const answers =
            getFillMeCorrectAnswers(
                host,
                inputs.length
            );

        if (
            !inputs.length ||
            answers.length !==
                inputs.length
        ) {
            return null;
        }

        const expected =
            inputs.map(
                (
                    inputInfo,
                    orderIndex
                ) => {
                    const answerInfo =
                        answers.find(
                            item =>
                                item.index ===
                                inputInfo.index
                        ) ||
                        answers[
                            orderIndex
                        ];

                    return {
                        index:
                            inputInfo.index,

                        answer:
                            answerInfo?.answer ||
                            "",

                        alternatives:
                            answerInfo
                                ?.alternatives
                                ?.slice() ||
                            []
                    };
                }
            );

        if (
            expected.some(
                item =>
                    !item.answer ||
                    !item.alternatives.length
            )
        ) {
            return null;
        }

        const signature =
            getFillMeSignature(
                host
            );

        if (
            !signature
        ) {
            return null;
        }

        return {
            type:
                "fill-me",

            host,

            expected,

            currentId:
                getHostPrimaryId(
                    host
                ),

            title:
                norm(
                    host?.jsonQuestion
                        ?.title ||
                    ""
                ),

            signature,

            method:
                "correctAnswer + native input value + host.onChange + userAnswer verify"
        };
    }

    async function runFillMeHandler(
        context
    ) {
        let host =
            context.host;

        const expected =
            context.expected.map(
                item => ({
                    index:
                        item.index,

                    answer:
                        item.answer,

                    alternatives:
                        item.alternatives.slice()
                })
            );

        const signature =
            context.signature;

        log(
            "HANDLER fill-me v1.5.0:",
            {
                id:
                    context.currentId,

                count:
                    expected.length,

                expected:
                    expected
                        .map(
                            item =>
                                item.answer
                        )
                        .join(
                            " | "
                        ),

                method:
                    context.method
            }
        );

        if (
            CONFIG.debug
        ) {
            console.log(
                "FILL-ME correctAnswer:",
                host?.correctAnswer
            );

            console.log(
                "FILL-ME userAnswer before:",
                host?.userAnswer
            );

            try {
                console.log(
                    "FILL-ME getUserAnswer before:",
                    typeof host
                        ?.getUserAnswer ===
                    "function"
                        ? host.getUserAnswer()
                        : "N/A"
                );
            } catch {}

            console.table(
                expected.map(
                    item => ({
                        index:
                            item.index,

                        answer:
                            item.answer,

                        alternatives:
                            item.alternatives.join(
                                " | "
                            )
                    })
                )
            );
        }

        for (
            let i = 0;
            i < expected.length;
            i++
        ) {
            if (
                !host?.isConnected ||
                getFillMeSignature(
                    host
                ) !==
                signature
            ) {
                host =
                    getActiveFillMeHost();
            }

            if (
                !host ||
                getFillMeSignature(
                    host
                ) !==
                signature
            ) {
                error(
                    "fill-me: mất host hoặc signature đổi tại input",
                    i
                );

                return false;
            }

            const answerInfo =
                expected[i];

            const inputs =
                getFillMeInputs(
                    host
                );

            const inputInfo =
                inputs.find(
                    item =>
                        item.index ===
                        answerInfo.index
                );

            if (
                !inputInfo
            ) {
                error(
                    "fill-me: thiếu input ind",
                    answerInfo.index
                );

                return false;
            }

            const inputValue =
                String(
                    inputInfo.input
                        ?.value ??
                    ""
                );

            const stateValue =
                getFillMeUserAnswerValue(
                    host,
                    answerInfo.index
                );

            if (
                fillMeMatchesAny(
                    inputValue,
                    answerInfo.alternatives
                ) &&
                fillMeMatchesAny(
                    stateValue,
                    answerInfo.alternatives
                )
            ) {
                log(
                    `FILL-ME ${i + 1}/${expected.length}:`,
                    "đã đúng sẵn",
                    stateValue
                );

                continue;
            }

            log(
                `FILL-ME ${i + 1}/${expected.length}:`,
                `ind=${answerInfo.index}`,
                `SET ${answerInfo.answer}`
            );

            const committed =
                await commitFillMeAnswer(
                    host,
                    inputInfo,
                    answerInfo
                );

            if (
                !committed
            ) {
                error(
                    "fill-me VERIFY FAIL:",
                    {
                        index:
                            answerInfo.index,

                        answer:
                            answerInfo.answer,

                        inputValue:
                            String(
                                getFillMeInputs(
                                    host
                                ).find(
                                    item =>
                                        item.index ===
                                        answerInfo.index
                                )?.input
                                    ?.value ??
                                ""
                            ),

                        userAnswer:
                            getFillMeUserAnswerValue(
                                host,
                                answerInfo.index
                            )
                    }
                );

                return false;
            }

            log(
                "FILL-ME VALUE OK:",
                answerInfo.index,
                getFillMeUserAnswerValue(
                    host,
                    answerInfo.index
                )
            );
        }

        const finalInputs =
            getFillMeInputs(
                host
            );

        for (
            const answerInfo
            of expected
        ) {
            const inputInfo =
                finalInputs.find(
                    item =>
                        item.index ===
                        answerInfo.index
                );

            const inputValue =
                String(
                    inputInfo?.input
                        ?.value ??
                    ""
                );

            const stateValue =
                getFillMeUserAnswerValue(
                    host,
                    answerInfo.index
                );

            if (
                !fillMeMatchesAny(
                    inputValue,
                    answerInfo.alternatives
                ) ||
                !fillMeMatchesAny(
                    stateValue,
                    answerInfo.alternatives
                )
            ) {
                error(
                    "fill-me FINAL VERIFY FAIL:",
                    {
                        index:
                            answerInfo.index,

                        expected:
                            answerInfo.alternatives,

                        inputValue,

                        stateValue
                    }
                );

                return false;
            }
        }

        log(
            "FILL-ME: đã điền đủ",
            expected.length,
            "ô và state OLM đã nhận"
        );

        const checked =
            await clickCheckAnswer(
                host
            );

        if (
            !checked
        ) {
            return false;
        }

        log(
            "PASS fill-me v1.5.0:",
            context.currentId ||
            "no-id"
        );

        return true;
    }

    // ============================================================
    // HANDLER 7 - SELECT TEXT MOBILE: API + SHADOW DOM
    // ============================================================

    function getSelectTextButtons(host) {
        const root = host?.shadowRoot || host?.renderRoot;

        if (!root?.querySelectorAll) {
            return [];
        }

        return [...root.querySelectorAll(
            'button.select-option[name^="select_"]'
        )]
            .filter(isVisible)
            .map(button => ({
                button,
                index: Number(
                    String(button.getAttribute("name") || "")
                        .slice("select_".length)
                )
            }))
            .filter(x => Number.isInteger(x.index) && x.index >= 0)
            .sort((a, b) => a.index - b.index);
    }

    function getSelectTextChosenValue(button) {
        const chosen = button?.querySelector(
            ".select-option-item.selected"
        );

        return String(
            chosen?.textContent || ""
        ).trim();
    }

    function validateSelectTextOrder(host, blankIndex, count) {
        const order = host?.shuffleOrder?.[blankIndex];

        // Some versions populate shuffleOrder only after opening the sheet.
        if (order === undefined || order === null) {
            return true;
        }

        if (!Array.isArray(order) || order.length !== count) {
            warn("SELECT-TEXT: shuffleOrder không hợp lệ", blankIndex);
            return false;
        }

        const indexes = order.map(Number);

        return indexes.every(
            x => Number.isInteger(x) && x >= 0 && x < count
        ) && new Set(indexes).size === count;
    }

    function matchSelectTextBank(host, buttons) {
        const root = host?.shadowRoot || host?.renderRoot;
        if (!root || !buttons.length || !SELECT_TEXT_BY_INDEX.size) {
            return null;
        }

        const hostText = selectTextNormalized(root.textContent || "");
        const hostIds = new Set(getHostQuestionIds(host));
        const index = host.indexQuestion;
        const hasIndex =
            index !== null && index !== undefined &&
            Number.isInteger(Number(index));
        const currentIndex = hasIndex ? Number(index) : -1;
        const candidates = [];

        for (const q of SELECT_TEXT_BY_INDEX.values()) {
            if (q.blanks.length !== buttons.length) {
                continue;
            }

            const idMatch = [q.id, q.apiId, q.mongoId]
                .some(id => !!id && hostIds.has(id));
            const indexMatch = hasIndex && currentIndex === q.apiPosition;
            const anchorHits = q.anchors
                .filter(a => a.length >= 10 && hostText.includes(a))
                .length;

            // A question number alone is not a safe identity: it is checked
            // against the visible question text before we click anything.
            const credible = idMatch ||
                anchorHits >= 2 ||
                (indexMatch && anchorHits >= 1) ||
                (q.anchors.length === 1 && anchorHits === 1);

            if (!credible) {
                continue;
            }

            candidates.push({
                q,
                score:
                    (idMatch ? 10000 : 0) +
                    anchorHits * 100 +
                    (indexMatch ? 10 : 0)
            });
        }

        candidates.sort((a, b) => b.score - a.score);

        if (
            candidates.length > 1 &&
            candidates[0].score === candidates[1].score
        ) {
            warn("SELECT-TEXT: nhiều câu API trùng khớp, không đoán");
            return null;
        }

        return candidates[0]?.q || null;
    }

    function getSelectTextContext() {
        const hosts = deepQueryAll("type-select-text-mobile")
            .filter(host =>
                !!(host.shadowRoot || host.renderRoot) &&
                host.isConnected &&
                isActuallyOnScreen(host)
            );

        const ranked = [];

        for (const host of hosts) {
            const buttons = getSelectTextButtons(host);
            if (!buttons.length) {
                continue;
            }

            if (buttons.some((x, i) => x.index !== i)) {
                continue;
            }

            const q = matchSelectTextBank(host, buttons);
            if (!q) {
                continue;
            }

            if (q.blanks.some(x =>
                !validateSelectTextOrder(
                    host,
                    x.blankIndex,
                    x.choices.length
                )
            )) {
                continue;
            }

            ranked.push({
                type: "select-text",
                host,
                q,
                buttons,
                currentId: q.apiId || q.id,
                expected: q.blanks,
                signature: q.blanks.map(x =>
                    `${x.blankIndex}:${x.choices.map(selectTextNormalized).join("|")}`
                ).join(";"),
                method: "API q_type=11 + original-first + popup text verify",
                onScreenCount: buttons.filter(x =>
                    isActuallyOnScreen(x.button)
                ).length
            });
        }

        ranked.sort((a, b) =>
            b.onScreenCount - a.onScreenCount
        );

        return ranked[0] || null;
    }

    function getSelectTextPopupChoices(host) {
        const root = host?.shadowRoot || host?.renderRoot;
        if (!root?.querySelectorAll) {
            return [];
        }

        return [...root.querySelectorAll(
            ".select-option-item"
        )]
            .filter(el =>
                !el.closest("button.select-option") &&
                isVisible(el)
            );
    }

    async function waitSelectTextPopupChoices(host, timeoutMs = 1400) {
        const deadline = Date.now() + timeoutMs;

        while (Date.now() <= deadline) {
            const choices = getSelectTextPopupChoices(host);
            if (choices.length) {
                return choices;
            }
            await sleep(90);
        }

        return [];
    }

    async function waitSelectTextCommit(host, index, expected, timeoutMs = 1400) {
        const deadline = Date.now() + timeoutMs;

        while (Date.now() <= deadline) {
            if (!host?.isConnected) {
                return false;
            }

            const button = getSelectTextButtons(host)
                .find(x => x.index === index)?.button;
            const selected = getSelectTextChosenValue(button);

            if (selectTextNormalized(selected) ===
                selectTextNormalized(expected)) {
                return true;
            }

            await sleep(90);
        }

        return false;
    }

    async function runSelectTextHandler(context) {
        const host = context.host;
        const q = context.q;

        if (!host?.isConnected || !q || !context.expected.length) {
            return false;
        }

        log("HANDLER select-text v1.5.2", {
            id: context.currentId,
            title: q.title,
            count: context.expected.length,
            expected: context.expected.map(x => x.answer)
        });

        for (const blank of context.expected) {
            if (!host.isConnected) {
                return false;
            }

            const current = getSelectTextContext();
            if (!current || current.currentId !== context.currentId) {
                warn("SELECT-TEXT: câu thay đổi khi đang chạy");
                return false;
            }

            const button = getSelectTextButtons(host)
                .find(x => x.index === blank.blankIndex)?.button;

            if (!button) {
                error("SELECT-TEXT: thiếu ô", blank.blankIndex);
                return false;
            }

            if (!validateSelectTextOrder(
                host,
                blank.blankIndex,
                blank.choices.length
            )) {
                return false;
            }

            const selected = getSelectTextChosenValue(button);
            if (
                selectTextNormalized(selected) ===
                selectTextNormalized(blank.answer)
            ) {
                log("SELECT-TEXT: ô đã đúng", blank.blankIndex + 1);
                continue;
            }

            // The user verified native .click() on this exact component.
            button.click();

            const popup = await waitSelectTextPopupChoices(host);
            const matches = popup.filter(el =>
                selectTextNormalized(el.textContent) ===
                selectTextNormalized(blank.answer)
            );

            if (matches.length !== 1) {
                error("SELECT-TEXT: không tìm đúng lựa chọn", {
                    blank: blank.blankIndex,
                    expected: blank.answer,
                    found: popup.map(x => String(x.textContent || "").trim())
                });
                return false;
            }

            matches[0].click();

            const verified = await waitSelectTextCommit(
                host,
                blank.blankIndex,
                blank.answer
            );

            if (!verified) {
                error("SELECT-TEXT: xác minh ô thất bại", {
                    blank: blank.blankIndex,
                    expected: blank.answer
                });
                return false;
            }

            log("SELECT-TEXT: đã xác minh ô", blank.blankIndex + 1);
        }

        const finalButtons = getSelectTextButtons(host);
        const fullyVerified = context.expected.every(blank => {
            const button = finalButtons
                .find(x => x.index === blank.blankIndex)?.button;
            return selectTextNormalized(getSelectTextChosenValue(button)) ===
                selectTextNormalized(blank.answer);
        });

        if (!fullyVerified) {
            error("SELECT-TEXT: không đủ đáp án, không nộp bài");
            return false;
        }

        log("SELECT-TEXT: xác minh đủ ô, bấm Kiểm tra đáp án");
        return await clickCheckAnswer(host);
    }

    function debugSelectText() {
        const context = getSelectTextContext();

        if (!context) {
            console.warn(
                "[OLM AUTO] Chưa khớp select-text DOM với dữ liệu API; thử tải lại bài"
            );
            return null;
        }

        console.log("SELECT-TEXT MATCH", {
            id: context.currentId,
            title: context.q.title,
            index: context.host.indexQuestion,
            anchors: context.q.anchors,
            order: context.host.shuffleOrder,
            apiCount: SELECT_TEXT_BY_INDEX.size,
            latestResponseSize: SELECT_TEXT_LAST_LOAD_SIZE
        });

        console.table(context.expected.map(blank => ({
            blank: blank.blankIndex + 1,
            authoredChoices: blank.choices.join(" | "),
            expected: blank.answer,
            chosen: getSelectTextChosenValue(
                context.buttons.find(x => x.index === blank.blankIndex)?.button
            ),
            shuffle: JSON.stringify(
                context.host.shuffleOrder?.[blank.blankIndex] ?? null
            )
        })));

        return {
            id: context.currentId,
            title: context.q.title,
            expected: context.expected,
            anchors: context.q.anchors,
            signature: context.signature
        };
    }

    // ============================================================
    // ============================================================
    // HANDLER 8 - SORT LIST MOBILE: VERIFIED UP/DOWN BUTTONS
    // ============================================================

    function getSortListRoot(host) {
        return host?.shadowRoot || host?.renderRoot || null;
    }

    function getSortListItems(host) {
        const root = getSortListRoot(host);
        if (!root?.querySelectorAll) {
            return [];
        }

        const lists = [...root.querySelectorAll("ul.sortable-list")]
            .filter(isVisible);
        if (lists.length !== 1) {
            return [];
        }

        return [...lists[0].querySelectorAll("li.sortable-item")]
            .filter(isVisible);
    }

    function getSortListVisibleOrder(
        host,
        normalizeItem = sortListNormalized
    ) {
        return getSortListItems(host).map(el =>
            normalizeItem(el.textContent || "")
        );
    }

    function sameSortListSequence(actual, expected) {
        return actual.length === expected.length &&
            actual.every((x, index) => x === expected[index]);
    }

    function sameSortListSet(actual, expected) {
        if (actual.length !== expected.length) {
            return false;
        }

        // Duplicate texts make index-based movement unsafe.
        if (new Set(actual).size !== actual.length) {
            return false;
        }

        const a = [...actual].sort();
        const b = [...expected].sort();
        return sameSortListSequence(a, b);
    }

    function matchSortListBank(host, actualOrder) {
        if (!SORT_LIST_BY_INDEX.size || !actualOrder.length) {
            return null;
        }

        const hostIds = new Set(getHostQuestionIds(host));
        const rawIndex = host?.indexQuestion;
        const index = Number(rawIndex);
        const hasIndex = rawIndex !== undefined &&
            rawIndex !== null &&
            rawIndex !== "" &&
            Number.isInteger(index) && index >= 0;

        const candidates = [];
        const compactOrder = getSortListVisibleOrder(
            host,
            sortListFormattedKey
        );

        for (const record of SORT_LIST_BY_INDEX.values()) {
            const matching = sortListMatchMode(
                record,
                actualOrder,
                compactOrder
            );
            if (!matching) {
                continue;
            }

            const ids = [record.id, record.apiId, record.mongoId];
            const idMatch = ids.some(id => id && hostIds.has(id));
            const indexMatch = hasIndex && index === record.apiPosition;

            candidates.push({
                record,
                matching,
                // Compare API identity first. Do NOT break ties using
                // text formatting: same labels can belong to different
                // questions with different correct sequences.
                score: (idMatch ? 10000 : 0) +
                    (indexMatch ? 100 : 0),
                idMatch,
                indexMatch
            });
        }

        candidates.sort((a, b) => b.score - a.score);

        if (!candidates.length) {
            return null;
        }

        // With multiple possible mappings, only an unambiguous identity wins.
        if (
            candidates.length > 1 &&
            candidates[0].score === candidates[1].score
        ) {
            warn("SORT-LIST: nhiều câu API có cùng nội dung; không đoán");
            return null;
        }

        // A unique whole-list match is acceptable without host IDs.
        // When two API records tie, refuse instead of guessing.
        return candidates[0];
    }

    function getSortListContext() {
        const hosts = deepQueryAll("type-sort-list-mobile")
            .filter(host =>
                host.isConnected &&
                !!getSortListRoot(host) &&
                isActuallyOnScreen(host)
            );

        const ranked = [];
        for (const host of hosts) {
            const items = getSortListItems(host);
            if (items.length < 2) {
                continue;
            }

            const actual = getSortListVisibleOrder(host);
            const matched = matchSortListBank(host, actual);
            if (!matched) {
                continue;
            }

            const record = matched.record;
            const compare = matched.matching;
            ranked.push({
                type: "sort-list",
                host,
                q: record,
                currentId: record.apiId || record.id,
                expected: record.orderedItems,
                normalizedExpected: compare.expected,
                normalizer: compare.normalize,
                matchMode: compare.name,
                signature: compare.expected.join("||"),
                method: "API q_type=5 + verified rich-text matching + adjacent arrows",
                onScreenCount: items.filter(isActuallyOnScreen).length
            });
        }

        ranked.sort((a, b) =>
            b.onScreenCount - a.onScreenCount
        );
        return ranked[0] || null;
    }

    async function waitSortListAdjacentSwap(
        host,
        previous,
        index,
        normalizeItem = sortListNormalized
    ) {
        const deadline = Date.now() + CONFIG.sortListVerifyTimeoutMs;
        const desired = [...previous];
        [desired[index - 1], desired[index]] =
            [desired[index], desired[index - 1]];

        while (Date.now() <= deadline) {
            if (!host?.isConnected) {
                return false;
            }

            const actual = getSortListVisibleOrder(host, normalizeItem);
            if (sameSortListSequence(actual, desired)) {
                return true;
            }

            // Someone changed other rows while the script was moving a row.
            // A new, unexpected complete order is unsafe to click through.
            if (
                !sameSortListSequence(actual, previous) &&
                !sameSortListSequence(actual, desired)
            ) {
                warn("SORT-LIST: thứ tự thay đổi ngoài thao tác dự kiến");
                return false;
            }

            await sleep(CONFIG.sortListAfterMoveMs);
        }

        warn("SORT-LIST: click chưa được xác minh trước timeout");
        return false;
    }

    async function runSortListHandler(context) {
        const host = context.host;
        const expected = [...context.normalizedExpected];
        const normalizeItem = context.normalizer || sortListNormalized;
        const readOrder = () => getSortListVisibleOrder(host, normalizeItem);

        if (
            !host?.isConnected ||
            !context.q ||
            expected.length < 2
        ) {
            return false;
        }

        const before = readOrder();
        if (!sameSortListSet(before, expected)) {
            warn("SORT-LIST: mục hiển thị không khớp dữ liệu API");
            return false;
        }

        log("HANDLER sort-list v1.5.4", {
            id: context.currentId,
            title: context.q.title,
            count: expected.length,
            matchMode: context.matchMode,
            original: context.q.orderedItems,
            before
        });

        let moves = 0;
        const maxMoves = expected.length * (expected.length - 1) / 2;

        for (let targetIndex = 0; targetIndex < expected.length; targetIndex++) {
            if (!host.isConnected) {
                return false;
            }

            let currentOrder = readOrder();
            let currentIndex = currentOrder.indexOf(expected[targetIndex]);
            if (currentIndex < targetIndex) {
                error("SORT-LIST: mục cần đặt đã vượt lên sai vị trí");
                return false;
            }

            while (currentIndex > targetIndex) {
                if (!host.isConnected || ++moves > maxMoves) {
                    return false;
                }

                const liveItems = getSortListItems(host);
                const oldOrder = readOrder();
                if (
                    !sameSortListSet(oldOrder, expected) ||
                    liveItems.length !== expected.length ||
                    oldOrder[currentIndex] !== expected[targetIndex]
                ) {
                    warn("SORT-LIST: dữ liệu đã thay đổi, dừng để tránh click sai");
                    return false;
                }

                // A native click on span.up was verified by the user in OLM.
                const up = liveItems[currentIndex].querySelector("span.up");
                if (!up || !isVisible(up)) {
                    error("SORT-LIST: không tìm thấy nút lên", currentIndex);
                    return false;
                }

                up.click();

                const moved = await waitSortListAdjacentSwap(
                    host,
                    oldOrder,
                    currentIndex,
                    normalizeItem
                );

                if (!moved) {
                    return false;
                }

                currentIndex--;
                log("SORT-LIST: đã di chuyển và xác minh", {
                    from: currentIndex + 2,
                    to: currentIndex + 1,
                    item: expected[targetIndex]
                });
            }
        }

        const after = readOrder();
        if (!sameSortListSequence(after, expected)) {
            error("SORT-LIST: thứ tự cuối chưa chính xác, không nộp");
            return false;
        }

        const fresh = getSortListContext();
        if (
            !fresh ||
            fresh.host !== host ||
            fresh.currentId !== context.currentId ||
            !sameSortListSequence(fresh.normalizedExpected, expected)
        ) {
            warn("SORT-LIST: câu đã đổi trước lúc nộp");
            return false;
        }

        log("SORT-LIST: tất cả mục đã đúng thứ tự, bấm Kiểm tra đáp án");
        return await clickCheckAnswer(host);
    }

    function debugSortList() {
        const context = getSortListContext();
        if (!context) {
            warn("Chưa khớp sort-list DOM với dữ liệu API");
            return null;
        }

        const actual = getSortListVisibleOrder(
            context.host,
            context.normalizer
        );
        console.log("SORT-LIST MATCH", {
            id: context.currentId,
            title: context.q.title,
            questionIndex: context.host.indexQuestion,
            apiPosition: context.q.apiPosition,
            matchMode: context.matchMode,
            apiCount: SORT_LIST_BY_INDEX.size,
            responseSize: SORT_LIST_LAST_LOAD_SIZE
        });
        console.table(context.expected.map((text, i) => ({
            position: i + 1,
            expected: text,
            actual: getSortListItems(context.host)[i]?.textContent?.trim(),
            correctPlace: actual[i] === context.normalizedExpected[i]
        })));

        return {
            id: context.currentId,
            expected: [...context.expected],
            actual,
            signature: context.signature
        };
    }

    // HANDLER REGISTRY
    // ============================================================

    const HANDLERS = [
        {
            type:
                "true-false",

            detect:
                getTrueFalseContext,

            run:
                runTrueFalseHandler
        },

        {
            type:
                "group-list",

            detect:
                getGroupListContext,

            run:
                runGroupListHandler
        },

        {
            type:
                "two-list",

            detect:
                getTwoListContext,

            run:
                runTwoListHandler
        },

        {
            type:
                "drag-text",

            detect:
                getDragTextContext,

            run:
                runDragTextHandler
        },

        {
            type:
                "select-text",

            detect:
                getSelectTextContext,

            run:
                runSelectTextHandler
        },

        {
            type:
                "sort-list",

            detect:
                getSortListContext,

            run:
                runSortListHandler
        },

        {
            type:
                "fill-me",

            detect:
                getFillMeContext,

            run:
                runFillMeHandler
        },

        {
            type:
                "single-choice",

            detect:
                getSingleChoiceContext,

            run:
                runSingleChoiceHandler
        }
    ];

    function detectCurrentHandler() {
        for (
            const handler
            of HANDLERS
        ) {
            try {
                const context =
                    handler.detect();

                if (
                    context
                ) {
                    return {
                        handler,
                        context
                    };
                }

            } catch (
                e
            ) {
                warn(
                    `Detect handler ${handler.type} lỗi:`,
                    e
                );
            }
        }

        return null;
    }

    function getContextKey(
        context
    ) {
        const id =
            context.currentId ||
            context.q?.apiId ||
            context.q?.id ||
            getHostPrimaryId(
                context.host
            ) ||
            "";

        const index =
            context.host
                ?.indexQuestion ??
            context.host
                ?.currentY ??
            "";

        let signature =
            "";

        if (
            context.type ===
            "true-false"
        ) {
            signature =
                context.signature ||
                getTrueFalseSignature(
                    context.answers ||
                    []
                );
        }

        if (
            context.type ===
            "group-list"
        ) {
            signature =
                context.mappings
                    .map(
                        mapping =>
                            groupListNorm(
                                mapping.item
                            ) +
                            ">" +
                            groupListNorm(
                                mapping.group
                            )
                    )
                    .join(
                        ","
                    );
        }

        if (
            context.type ===
            "two-list"
        ) {
            signature =
                context.signature ||
                getTwoListSignature(
                    context.host
                );
        }

        if (
            context.type ===
            "fill-me"
        ) {
            signature =
                context.signature ||
                getFillMeSignature(
                    context.host
                );
        }

        if (
            context.type ===
            "drag-text"
        ) {
            signature =
                context.signature ||
                getDragTextSignature(
                    context.host
                );
        }

        if (
            context.type ===
            "select-text"
        ) {
            signature = context.signature || "";
        }

        if (
            context.type ===
            "sort-list"
        ) {
            signature = context.signature || "";
        }

        const title =
            norm(
                context.host
                    ?.jsonQuestion
                    ?.title ||

                context.q
                    ?.title ||

                ""
            );

        return [
            context.type,
            id,
            title,
            index,
            signature
        ].join(
            ":"
        );
    }


    // ============================================================
    // TOTAL-EXAM FAKE TIME SCHEDULER
    // ============================================================

    function clampNumber(
        value,
        min,
        max
    ) {
        return Math.max(
            min,
            Math.min(
                max,
                value
            )
        );
    }

    function randomBetween(
        min,
        max
    ) {
        return (
            min +
            Math.random() *
            (
                max -
                min
            )
        );
    }

    function getExamUrlKey() {
        // A change of question index must not start a new exam timer.
        // Preserve course/assignment IDs so another exercise gets its own run.
        try {
            const url = new URL(location.href);
            for (const name of [
                "question", "questionindex", "question_index", "qindex",
                "currentquestion", "current_question", "cau", "step", "page"
            ]) {
                for (const key of [...url.searchParams.keys()]) {
                    if (key.toLowerCase() === name) {
                        url.searchParams.delete(key);
                    }
                }
            }
            url.hash = "";
            return url.origin + url.pathname + url.search;
        } catch {
            return location.origin + location.pathname + location.search;
        }
    }

    function getContextQuestionNumber(
        context
    ) {
        const host =
            context?.host;

        const zeroBased = [
            host?.indexQuestion,
            host?.currentY,
            host?.currentQuestionIndex,
            host?.questionIndex
        ];

        for (
            const value
            of zeroBased
        ) {
            const n =
                Number(
                    value
                );

            if (
                Number.isInteger(
                    n
                ) &&
                n >= 0
            ) {
                return n + 1;
            }
        }

        const oneBased = [
            host?.questionNumber,
            host?.currentQuestionNumber,
            host?.sttQuestion
        ];

        for (
            const value
            of oneBased
        ) {
            const n =
                Number(
                    value
                );

            if (
                Number.isInteger(
                    n
                ) &&
                n >= 1
            ) {
                return n;
            }
        }

        // Prefer this question's authored API ordinal over generic visible
        // navigation buttons which often contain unrelated "Câu 1" labels.
        const apiPosition = Number(context?.q?.apiPosition);
        if (
            context?.q?.apiPosition !== undefined &&
            context?.q?.apiPosition !== null &&
            Number.isInteger(apiPosition) &&
            apiPosition >= 0
        ) {
            return apiPosition + 1;
        }

        try {
            const candidates = deepQueryAll(
                "h1, h2, h3, h4, [class*='question-title'], " +
                "[class*='question-number'], [class*='cau']"
            ).filter(isActuallyOnScreen);
            const seen = new Set();
            for (const el of candidates) {
                const text = String(
                    el.innerText || el.textContent || ""
                ).replace(/\s+/g, " ").trim();
                // Ignore long blocks and generic numbered navigation lists.
                if (text.length > 110) {
                    continue;
                }
                const match = text.match(/^Câu\s+(\d+)/i);
                if (match) {
                    const number = Number(match[1]);
                    if (Number.isInteger(number) && number >= 1) {
                        seen.add(number);
                    }
                }
            }
            // Conflicting visible question numbers are ambiguous, not a
            // reason to release the Fake Time wait immediately.
            if (seen.size === 1) {
                return [...seen][0];
            }
        } catch {}

        // With no trustworthy ordinal, the scheduler tracks stable question
        // contexts and conservatively blocks early finish if total is unknown.
        return 0;
    }

    function readLengthHint(
        value
    ) {
        try {
            if (
                Array.isArray(
                    value
                )
            ) {
                return value.length;
            }

            if (
                value &&
                typeof value.length ===
                    "number"
            ) {
                return Number(
                    value.length
                ) || 0;
            }

            if (
                value &&
                typeof value.size ===
                    "number"
            ) {
                return Number(
                    value.size
                ) || 0;
            }

        } catch {}

        return 0;
    }

    function getContextTotalQuestions(
        context
    ) {
        const host =
            context?.host;

        const numberCandidates = [
            host?.totalQuestion,
            host?.totalQuestions,
            host?.questionCount,
            host?.countQuestion,
            host?.numberQuestion,
            host?.total_question,
            host?.jsonQuestion?.totalQuestion,
            host?.jsonQuestion?.totalQuestions
        ];

        for (
            const value
            of numberCandidates
        ) {
            const n =
                Number(
                    value
                );

            if (
                Number.isInteger(
                    n
                ) &&
                n >= 1
            ) {
                return n;
            }
        }

        const arrayCandidates = [
            host?.questions,
            host?.listQuestion,
            host?.questionList,
            host?.questionIds,
            host?.listQuestionId,
            host?.idsQuestion,
            host?.jsonQuestion?.questions
        ];

        for (
            const value
            of arrayCandidates
        ) {
            const len =
                readLengthHint(
                    value
                );

            if (
                len >= 1
            ) {
                return len;
            }
        }

        if (
            QUESTION_TOTAL_HINT >= 1
        ) {
            return QUESTION_TOTAL_HINT;
        }

        return 0;
    }

    function persistFakeExamSession() {
        if (!CONFIG.fakeTimeEnabled || !FAKE_EXAM.startedAt) {
            return;
        }
        try {
            sessionStorage.setItem(FAKE_EXAM_SESSION_KEY, JSON.stringify({
                version: 1,
                urlKey: FAKE_EXAM.urlKey,
                minutes: CONFIG.fakeTotalMinutes,
                startedAt: FAKE_EXAM.startedAt,
                targetEndAt: FAKE_EXAM.targetEndAt,
                scheduleBaseAt: FAKE_EXAM.scheduleBaseAt,
                startQuestion: FAKE_EXAM.startQuestion,
                observedStartQuestion: FAKE_EXAM.observedStartQuestion,
                totalQuestions: FAKE_EXAM.totalQuestions,
                totalKnown: FAKE_EXAM.totalKnown,
                lastQuestion: FAKE_EXAM.lastQuestion,
                weights: FAKE_EXAM.weights,
                cumulative: FAKE_EXAM.cumulative,
                observedKeys: FAKE_EXAM.observedKeys.slice(-350)
            }));
        } catch (e) {
            warn("Không lưu được lịch chờ của tab:", e);
        }
    }

    function clearPersistedFakeExamSession() {
        try {
            sessionStorage.removeItem(FAKE_EXAM_SESSION_KEY);
        } catch {}
    }

    function resetFakeExamTimer(reason = "manual-reset") {
        // Incrementing the serial invalidates any currently pending wait.
        FAKE_EXAM.sessionSerial++;
        FAKE_EXAM.startedAt = 0;
        FAKE_EXAM.targetEndAt = 0;
        FAKE_EXAM.scheduleBaseAt = 0;
        FAKE_EXAM.startQuestion = 0;
        FAKE_EXAM.observedStartQuestion = 1;
        FAKE_EXAM.totalQuestions = 0;
        FAKE_EXAM.totalKnown = false;
        FAKE_EXAM.lastQuestion = 0;
        FAKE_EXAM.urlKey = "";
        FAKE_EXAM.weights = [];
        FAKE_EXAM.cumulative = [];
        FAKE_EXAM.observedKeys = [];
        FAKE_EXAM.waitedKeys.clear();
        FAKE_EXAM.waitingKey = "";
        FAKE_EXAM.waitingUntil = 0;
        clearPersistedFakeExamSession();
        log("REAL TIME: bắt đầu lại đồng hồ", reason);
        updateOLMMenuStatus();
    }

    function restoreFakeExamSession() {
        if (!CONFIG.fakeTimeEnabled) {
            clearPersistedFakeExamSession();
            return false;
        }
        let saved;
        try {
            saved = JSON.parse(sessionStorage.getItem(FAKE_EXAM_SESSION_KEY));
        } catch {
            return false;
        }
        if (!saved || saved.version !== 1) {
            return false;
        }
        const now = Date.now();
        const duration = CONFIG.fakeTotalMinutes * 60000;
        const valid =
            saved.urlKey === getExamUrlKey() &&
            saved.minutes === CONFIG.fakeTotalMinutes &&
            Number.isFinite(saved.startedAt) &&
            saved.startedAt > 0 &&
            saved.startedAt <= now + 5000 &&
            now - saved.startedAt < 24 * 60 * 60 * 1000 &&
            saved.targetEndAt === saved.startedAt + duration &&
            Number.isFinite(saved.scheduleBaseAt) &&
            saved.scheduleBaseAt >= saved.startedAt &&
            Number.isInteger(saved.startQuestion) &&
            saved.startQuestion >= 1 &&
            Number.isInteger(saved.totalQuestions) &&
            saved.totalQuestions >= saved.startQuestion &&
            saved.totalQuestions <= 2000 &&
            Array.isArray(saved.weights) &&
            Array.isArray(saved.cumulative) &&
            saved.weights.length === saved.cumulative.length &&
            saved.cumulative.length ===
                saved.totalQuestions - saved.startQuestion + 1 &&
            saved.cumulative.every((ms, i) =>
                Number.isFinite(ms) && ms >= 0 &&
                (i === 0 || ms >= saved.cumulative[i - 1])
            );
        if (!valid) {
            clearPersistedFakeExamSession();
            return false;
        }
        FAKE_EXAM.startedAt = saved.startedAt;
        FAKE_EXAM.targetEndAt = saved.targetEndAt;
        FAKE_EXAM.scheduleBaseAt = saved.scheduleBaseAt;
        FAKE_EXAM.startQuestion = saved.startQuestion;
        FAKE_EXAM.observedStartQuestion =
            Number.isInteger(saved.observedStartQuestion) &&
            saved.observedStartQuestion >= 1
                ? saved.observedStartQuestion : saved.startQuestion;
        FAKE_EXAM.totalQuestions = saved.totalQuestions;
        FAKE_EXAM.totalKnown = !!saved.totalKnown;
        FAKE_EXAM.lastQuestion = saved.lastQuestion || saved.startQuestion;
        FAKE_EXAM.urlKey = saved.urlKey;
        FAKE_EXAM.weights = [...saved.weights];
        FAKE_EXAM.cumulative = [...saved.cumulative];
        FAKE_EXAM.observedKeys = Array.isArray(saved.observedKeys)
            ? saved.observedKeys.filter(x => typeof x === "string").slice(-350)
            : [];
        FAKE_EXAM.sessionSerial++;
        log("REAL TIME: tiếp tục đồng hồ sau tải lại trang", {
            startedAt: new Date(saved.startedAt).toLocaleTimeString(),
            remaining: formatDuration(saved.targetEndAt - now)
        });
        return true;
    }

    function getFakeQuestionOrdinal(context) {
        const direct = getContextQuestionNumber(context);
        if (direct > 0) {
            return direct;
        }
        // Fallback for components with no native/API question number:
        // count observed unique question contexts, never skip timing silently.
        const key = getContextKey(context);
        const existing = FAKE_EXAM.observedKeys.indexOf(key);
        if (existing >= 0) {
            return FAKE_EXAM.observedStartQuestion + existing;
        }
        if (FAKE_EXAM.observedKeys.length >= 350) {
            // Unknown numbering: conservative deadline instead of early finish.
            return Math.max(FAKE_EXAM.totalQuestions, FAKE_EXAM.startQuestion);
        }
        FAKE_EXAM.observedKeys.push(key);
        persistFakeExamSession();
        return FAKE_EXAM.observedStartQuestion + FAKE_EXAM.observedKeys.length - 1;
    }

    function buildVariableWeights(
        count
    ) {
        const weights = [];

        for (
            let i = 0;
            i < count;
            i++
        ) {
            let w =
                randomBetween(
                    0.58,
                    1.48
                );

            // Thỉnh thoảng tạo một câu lâu hơn / nhanh hơn rõ rệt.
            const roll =
                Math.random();

            if (
                roll < 0.12
            ) {
                w *=
                    randomBetween(
                        1.22,
                        1.55
                    );

            } else if (
                roll > 0.90
            ) {
                w *=
                    randomBetween(
                        0.58,
                        0.80
                    );
            }

            weights.push(
                Math.max(
                    0.18,
                    w
                )
            );
        }

        return weights;
    }

    function buildFakeSchedule(
        startQuestion,
        totalQuestions,
        totalMs
    ) {
        const count =
            Math.max(
                1,
                totalQuestions -
                startQuestion +
                1
            );

        const weights =
            buildVariableWeights(
                count
            );

        const sum =
            weights.reduce(
                (
                    a,
                    b
                ) =>
                    a + b,
                0
            ) || 1;

        let running = 0;

        const cumulative =
            weights.map(
                weight => {
                    running +=
                        weight;

                    return (
                        totalMs *
                        running /
                        sum
                    );
                }
            );

        // Câu cuối luôn ép đúng mốc tổng đã nhập.
        cumulative[
            cumulative.length - 1
        ] =
            totalMs;

        return {
            weights,
            cumulative
        };
    }

    function startFakeExamSession(context) {
        const now = Date.now();
        const minutes = clampNumber(CONFIG.fakeTotalMinutes, 1, 999);
        const direct = getContextQuestionNumber(context);
        const question = Math.max(1, direct || 1);
        const detectedTotal = getContextTotalQuestions(context);
        const totalKnown = detectedTotal >= question;
        // No trustworthy total means wait until the deadline on this question,
        // rather than guessing N and completing an exam too early.
        const total = totalKnown ? detectedTotal : question;
        const duration = minutes * 60 * 1000;
        const schedule = buildFakeSchedule(question, total, duration);
        FAKE_EXAM.sessionSerial++;
        FAKE_EXAM.startedAt = now;
        FAKE_EXAM.targetEndAt = now + duration;
        FAKE_EXAM.scheduleBaseAt = now;
        FAKE_EXAM.startQuestion = question;
        FAKE_EXAM.observedStartQuestion = question;
        FAKE_EXAM.totalQuestions = total;
        FAKE_EXAM.totalKnown = totalKnown;
        FAKE_EXAM.lastQuestion = question;
        FAKE_EXAM.urlKey = getExamUrlKey();
        FAKE_EXAM.weights = schedule.weights;
        FAKE_EXAM.cumulative = schedule.cumulative;
        FAKE_EXAM.observedKeys = [getContextKey(context)];
        FAKE_EXAM.waitedKeys.clear();
        FAKE_EXAM.waitingKey = "";
        FAKE_EXAM.waitingUntil = 0;
        persistFakeExamSession();
        log("REAL TIME: phiên mới", {
            minutes, firstQuestion: question,
            totalQuestions: totalKnown ? total : "chưa xác định",
            deadline: new Date(FAKE_EXAM.targetEndAt).toLocaleTimeString()
        });
    }

    function rebuildFakeScheduleFromProgress(question, total, reason) {
        const base = Date.now();
        const first = Math.max(1, Math.floor(question || 1));
        const last = Math.max(first, Math.floor(total || first));
        const remaining = Math.max(0, FAKE_EXAM.targetEndAt - base);
        const schedule = buildFakeSchedule(first, last, remaining);
        // Keep the original startedAt/targetEndAt; never restart elapsed time.
        FAKE_EXAM.scheduleBaseAt = base;
        FAKE_EXAM.startQuestion = first;
        FAKE_EXAM.totalQuestions = last;
        FAKE_EXAM.weights = schedule.weights;
        FAKE_EXAM.cumulative = schedule.cumulative;
        FAKE_EXAM.waitedKeys.clear();
        persistFakeExamSession();
        log("REAL TIME: tính lại lịch còn lại", reason, {
            atQuestion: first,
            total: last,
            remaining: formatDuration(remaining)
        });
    }

    function refreshFakeScheduleIfNeeded(context) {
        if (!FAKE_EXAM.startedAt) {
            startFakeExamSession(context);
            return;
        }
        if (getExamUrlKey() !== FAKE_EXAM.urlKey) {
            resetFakeExamTimer("đổi bài / địa chỉ");
            startFakeExamSession(context);
            return;
        }
        const question = getFakeQuestionOrdinal(context);
        const detectedTotal = getContextTotalQuestions(context);
        const reliable = detectedTotal >= question;
        // An API response may reveal the real count after the first click.
        // Change the remaining question weights, not the session start time.
        if (reliable && (
            !FAKE_EXAM.totalKnown ||
            detectedTotal !== FAKE_EXAM.totalQuestions
        )) {
            FAKE_EXAM.totalKnown = true;
            rebuildFakeScheduleFromProgress(question, detectedTotal, "cập nhật số câu");
        }
        if (question > FAKE_EXAM.lastQuestion) {
            FAKE_EXAM.lastQuestion = question;
            persistFakeExamSession();
        }
        // Returning to question 1 may simply be navigation or a reload.
        // It is NOT proof of a new attempt. Reset is explicit in the menu.
    }

    function getFakeTargetForQuestion(context) {
        refreshFakeScheduleIfNeeded(context);
        const question = getFakeQuestionOrdinal(context);
        const relative = question - FAKE_EXAM.startQuestion;
        if (!FAKE_EXAM.startedAt || relative < 0 ||
            relative >= FAKE_EXAM.cumulative.length ||
            !FAKE_EXAM.totalKnown) {
            // Safe fallback: do not silently skip the real-time delay.
            return FAKE_EXAM.targetEndAt;
        }
        // On the last question this equals the true session deadline.
        return Math.min(
            FAKE_EXAM.targetEndAt,
            FAKE_EXAM.scheduleBaseAt + FAKE_EXAM.cumulative[relative]
        );
    }

    function updateFakeTargetMinutes(nextMinutes, reason = "đổi phút") {
        const next = clampNumber(Math.round(Number(nextMinutes) || 30), 1, 999);
        if (CONFIG.fakeTotalMinutes === next) {
            return false;
        }
        CONFIG.fakeTotalMinutes = next;
        if (CONFIG.fakeTimeEnabled && FAKE_EXAM.startedAt) {
            // Re-anchor only the deadline relative to the ORIGINAL start.
            FAKE_EXAM.targetEndAt = FAKE_EXAM.startedAt + next * 60000;
            let question = Math.max(FAKE_EXAM.startQuestion, FAKE_EXAM.lastQuestion);
            try {
                const current = detectCurrentHandler()?.context;
                if (current) {
                    question = getFakeQuestionOrdinal(current);
                }
            } catch {}
            rebuildFakeScheduleFromProgress(
                question, Math.max(question, FAKE_EXAM.totalQuestions), reason
            );
        }
        persistFakeExamSession();
        updateOLMMenuStatus();
        return true;
    }

    // The tab-scoped timeline survives reload and Auto ON/OFF switches.
    // Called once after all scheduler functions have been declared.
    restoreFakeExamSession();

    // Read-only diagnostics for verifying the real-clock scheduler in DevTools.
    // Calling this function never starts an exam session or triggers a click.
    function getFakeExamDiagnosticSnapshot() {
        const now = Date.now();
        const active = CONFIG.fakeTimeEnabled && FAKE_EXAM.startedAt > 0;
        let current = null;
        try {
            current = detectCurrentHandler()?.context || null;
        } catch {}
        let question = 0;
        if (current) {
            question = getContextQuestionNumber(current);
            if (!question) {
                const observed = FAKE_EXAM.observedKeys.indexOf(
                    getContextKey(current)
                );
                if (observed >= 0) {
                    question = FAKE_EXAM.observedStartQuestion + observed;
                }
            }
        }
        const offset = question - FAKE_EXAM.startQuestion;
        const targetAt = active && question > 0 &&
            FAKE_EXAM.totalKnown && offset >= 0 &&
            offset < FAKE_EXAM.cumulative.length
                ? Math.min(
                    FAKE_EXAM.targetEndAt,
                    FAKE_EXAM.scheduleBaseAt + FAKE_EXAM.cumulative[offset]
                ) : FAKE_EXAM.targetEndAt;
        let hasSavedSession = false;
        try {
            const stored = JSON.parse(
                sessionStorage.getItem(FAKE_EXAM_SESSION_KEY)
            );
            hasSavedSession = stored?.urlKey === FAKE_EXAM.urlKey &&
                stored?.startedAt === FAKE_EXAM.startedAt && active;
        } catch {}
        let state = "OFF";
        if (CONFIG.fakeTimeEnabled) {
            state = !FAKE_EXAM.startedAt ? "WAITING_FOR_FIRST_QUESTION"
                : FAKE_EXAM.waitingKey ? "WAITING_FOR_TARGET"
                : !CONFIG.auto ? "AUTO_PAUSED_CLOCK_RUNNING"
                : now >= FAKE_EXAM.targetEndAt ? "DEADLINE_REACHED"
                : "SCHEDULE_ACTIVE";
        }
        return {
            version: "1.5.8",
            state,
            auto: CONFIG.auto,
            fakeTimeEnabled: CONFIG.fakeTimeEnabled,
            targetMinutes: CONFIG.fakeTotalMinutes,
            startedAt: FAKE_EXAM.startedAt,
            startedAtText: active
                ? new Date(FAKE_EXAM.startedAt).toLocaleTimeString("vi-VN")
                : "Chưa bắt đầu",
            targetEndAt: FAKE_EXAM.targetEndAt,
            targetEndAtText: active
                ? new Date(FAKE_EXAM.targetEndAt).toLocaleTimeString("vi-VN")
                : "Chưa bắt đầu",
            realElapsedMs: active
                ? Math.max(0, now - FAKE_EXAM.startedAt) : 0,
            remainingMs: active
                ? Math.max(0, FAKE_EXAM.targetEndAt - now) : 0,
            currentQuestion: question || null,
            scheduledQuestionCount: FAKE_EXAM.totalQuestions,
            countConfirmed: FAKE_EXAM.totalKnown,
            waiting: !!FAKE_EXAM.waitingKey,
            currentQuestionTargetAt: targetAt || 0,
            currentQuestionRemainingMs: targetAt
                ? Math.max(0, targetAt - now) : 0,
            savedAcrossReload: hasSavedSession,
            scheduleFrom: FAKE_EXAM.scheduleBaseAt,
            urlMatches: !active || FAKE_EXAM.urlKey === getExamUrlKey()
        };
    }

    function formatDuration(
        ms
    ) {
        ms =
            Math.max(
                0,
                Number(
                    ms
                ) || 0
            );

        const seconds =
            Math.ceil(
                ms / 1000
            );

        const m =
            Math.floor(
                seconds / 60
            );

        const s =
            seconds % 60;

        return (
            String(
                m
            ).padStart(
                2,
                "0"
            ) +
            ":" +
            String(
                s
            ).padStart(
                2,
                "0"
            )
        );
    }

    async function applyFakeExamDelay(context, key, force = false) {
        if (!CONFIG.fakeTimeEnabled) {
            return true;
        }
        // A forced one-question run may bypass CONFIG.auto, NEVER elapsed time.
        // The goal is real wall-clock waiting, not a changed displayed timer.
        let serial = 0;
        let previouslyLoggedTarget = 0;
        let seenLast = 0;
        let complete = false;
        try {
            const initialTarget = getFakeTargetForQuestion(context);
            serial = FAKE_EXAM.sessionSerial;
            FAKE_EXAM.waitingKey = key;
            FAKE_EXAM.waitingUntil = initialTarget;
            while (true) {
                if (FAKE_EXAM.sessionSerial !== serial ||
                    !CONFIG.fakeTimeEnabled ||
                    (!CONFIG.auto && !force) ||
                    FAKE_EXAM.urlKey !== getExamUrlKey()) {
                    return false;
                }
                // Re-read each iteration: editing target minutes must update
                // this wait immediately instead of leaving a stale timeout.
                const targetAt = getFakeTargetForQuestion(context);
                if (FAKE_EXAM.sessionSerial !== serial) {
                    return false;
                }
                FAKE_EXAM.waitingUntil = targetAt;
                const now = Date.now();
                const remaining = Math.max(0, targetAt - now);
                if (remaining <= 0) {
                    break;
                }
                if (targetAt !== previouslyLoggedTarget) {
                    log("REAL TIME: đợi tới mốc câu", {
                        question: getFakeQuestionOrdinal(context),
                        wait: formatDuration(remaining),
                        totalRemaining: formatDuration(
                            FAKE_EXAM.targetEndAt - now
                        )
                    });
                    previouslyLoggedTarget = targetAt;
                }
                updateOLMMenuStatus();
                await sleep(Math.min(500, remaining));
                if (Date.now() - seenLast > 1500) {
                    const live = detectCurrentHandler();
                    if (!live || getContextKey(live.context) !== key) {
                        log("REAL TIME: câu đã đổi khi đang chờ");
                        return false;
                    }
                    seenLast = Date.now();
                }
            }
            // Check DOM and identity again even when deadline has passed.
            const fresh = detectCurrentHandler();
            if (!fresh || getContextKey(fresh.context) !== key) {
                return false;
            }
            if (FAKE_EXAM.sessionSerial !== serial ||
                !CONFIG.fakeTimeEnabled ||
                (!CONFIG.auto && !force)) {
                return false;
            }
            FAKE_EXAM.waitedKeys.add(key);
            persistFakeExamSession();
            complete = true;
            return true;
        } finally {
            if (FAKE_EXAM.waitingKey === key) {
                FAKE_EXAM.waitingKey = "";
                FAKE_EXAM.waitingUntil = 0;
            }
            if (!complete) {
                log("REAL TIME: huỷ lượt chờ (cấu hình / câu thay đổi)");
            }
            updateOLMMenuStatus();
        }
    }

    // ============================================================
    // AUTO LOOP
    // ============================================================

    async function processCurrentQuestion(
        force = false
    ) {
        if (
            (
                !CONFIG.auto &&
                !force
            ) ||
            busy
        ) {
            return false;
        }

        const detected =
            detectCurrentHandler();

        if (
            !detected
        ) {
            rememberOLMMenuCurrent(null);
            return false;
        }

        let {
            handler,
            context
        } =
            detected;

        rememberOLMMenuCurrent(context);

        const key =
            getContextKey(
                context
            );

        if (
            !force &&
            key ===
                lastProcessedKey
        ) {
            return false;
        }

        busy =
            true;

        updateOLMMenuStatus();

        let attemptedHandlerType = null;
        let handlerOutcomeRecorded = false;

        try {
            const ready =
                await applyFakeExamDelay(
                    context,
                    key,
                    force
                );

            if (
                !ready
            ) {
                return false;
            }

            // Re-detect sau khi chờ để không dùng stale host.
            const freshDetected =
                detectCurrentHandler();

            if (
                !freshDetected
            ) {
                return false;
            }

            const freshKey =
                getContextKey(
                    freshDetected.context
                );

            if (
                freshKey !==
                key
            ) {
                log(
                    "Câu đã đổi trước lúc chạy handler -> bỏ snapshot cũ"
                );

                return false;
            }

            handler =
                freshDetected.handler;

            context =
                freshDetected.context;

            log(
                "CÂU HIỆN TẠI:",
                {
                    type:
                        context.type,

                    id:
                        context.currentId,

                    handler:
                        handler.type,

                    method:
                        context.method
                }
            );

            attemptedHandlerType = handler.type;
            const ok =
                await handler.run(
                    context
                );

            handlerOutcomeRecorded = true;
            trackOLMMenuHandlerAttempt(handler.type, !!ok);

            if (
                ok
            ) {
                lastProcessedKey =
                    key;

                FAKE_EXAM.lastQuestion =
                    Math.max(
                        FAKE_EXAM.lastQuestion,
                        getContextQuestionNumber(
                            context
                        ) || 0
                    );
            }

            return ok;

        } catch (
            e
        ) {
            if (attemptedHandlerType && !handlerOutcomeRecorded) {
                trackOLMMenuHandlerAttempt(attemptedHandlerType, false);
            }
            error(
                "AUTO ERROR:",
                e
            );

            return false;

        } finally {
            busy =
                false;

            updateOLMMenuStatus();
        }
    }

    setInterval(
        () => {
            processCurrentQuestion();
        },

        CONFIG.pollMs
    );

    // ============================================================
    // DEBUG SINGLE CHOICE
    // ============================================================

    function debugSingleChoice(
        context =
            getSingleChoiceContext()
    ) {
        if (!context) {
            console.warn(
                "[OLM AUTO] Không có single-choice context"
            );

            return null;
        }

        const {
            host
        } =
            context;

        const options =
            getVisibleOptions(
                host
            );

        const found =
            findQuestionByHostId(
                host
            );

        const q =
            found?.q ||
            strictFallbackQuestion(
                options
            );

        const order =
            q
                ? getShuffleOrder(
                    host,
                    options.length
                )
                : null;

        let mode =
            null;

        if (
            q &&
            order &&
            q.options.length ===
                options.length
        ) {
            mode =
                detectOrderMode(
                    q,
                    options,
                    order
                );
        }

        console.log(
            "===== SINGLE CHOICE DEBUG ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "IDS:",
            getHostQuestionIds(
                host
            )
        );

        console.log(
            "QUESTION:",
            q
        );

        console.log(
            "ORDER:",
            order
        );

        console.log(
            "MODE:",
            mode
        );

        return {
            host,
            q,
            order,
            mode
        };
    }

    // ============================================================
    // DEBUG TRUE FALSE
    // ============================================================

    function debugTrueFalse(
        context =
            getTrueFalseContext()
    ) {
        if (!context) {
            console.warn(
                "[OLM AUTO] Không có true-false context"
            );

            return null;
        }

        const {
            host,
            answers
        } =
            context;

        const buttons =
            getTrueFalseButtons(
                host
            );

        const rows =
            resolveTrueFalseRows(
                host,
                answers.length
            );

        console.log(
            "===== TRUE FALSE DEBUG v1.5.0 ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "ID:",
            getHostPrimaryId(
                host
            )
        );

        console.log(
            "mapCorrectAnswer:",
            host.mapCorrectAnswer
        );

        console.log(
            "answerDataParams.order:",
            getTrueFalseOrderPayload(
                host,
                answers.length
            )?.order ||
            "identity"
        );

        console.log(
            "SIGNATURE:",
            getTrueFalseSignature(
                answers
            )
        );

        console.log(
            "ANSWERS:",
            answers
        );

        console.table(
            rows.map(
                (
                    row,
                    i
                ) => ({
                    row:
                        i + 1,

                    expected:
                        answers[i]?.[1]
                            ? "Đ"
                            : "S",

                    selected:
                        getTrueFalseSelectedValue(
                            row
                        ) === null
                            ? "?"

                            : (
                                getTrueFalseSelectedValue(
                                    row
                                )
                                    ? "Đ"
                                    : "S"
                            ),

                    hasTrue:
                        !!row.trueEl,

                    hasFalse:
                        !!row.falseEl
                })
            )
        );

        return {
            host,
            answers,
            buttons,
            rows
        };
    }

    // ============================================================
    // DEBUG GROUP LIST
    // ============================================================

    function debugGroupList(
        context =
            getGroupListContext()
    ) {
        if (!context) {
            console.warn(
                "[OLM AUTO] Không có group-list context"
            );

            return null;
        }

        const {
            host,
            mappings
        } =
            context;

        const groups =
            getGroupListRealGroups(
                host
            );

        const verify =
            mappings.map(
                mapping => ({
                    item:
                        mapping.item,

                    group:
                        mapping.group,

                    pairID:
                        mapping.pairID,

                    ok:
                        groupListItemRenderedInGroup(
                            host,
                            mapping.item,
                            mapping.group
                        )
                })
            );

        console.log(
            "===== GROUP LIST DEBUG ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "GROUPS:",
            groups
        );

        console.table(
            verify
        );

        return {
            host,
            groups,
            mappings,
            verify
        };
    }

    // ============================================================
    // DEBUG DRAG TEXT
    // ============================================================

    function debugDragText(
        context =
            getDragTextContext()
    ) {
        if (
            !context
        ) {
            console.warn(
                "[OLM AUTO] Không có drag-text context"
            );

            return null;
        }

        const {
            host,
            expected
        } =
            context;

        const blanks =
            getDragTextBlanks(
                host
            );

        const originalNodes =
            getDragTextOriginalNodes(
                host
            );

        const shuffledNodes =
            getDragTextShuffledNodes(
                host
            );

        const order =
            getDragTextOrder(
                host,
                originalNodes.length
            );

        console.log(
            "===== DRAG TEXT DEBUG v1.5.0 ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "ID:",
            getHostPrimaryId(
                host
            )
        );

        console.log(
            "answerCorrect:",
            host.answerCorrect
        );

        console.log(
            "answerDataParams.order:",
            order
        );

        console.log(
            "answerOptionNodes:",
            originalNodes
        );

        console.log(
            "shuffledOptionNodes:",
            shuffledNodes
        );

        console.log(
            "SIGNATURE:",
            context.signature
        );

        console.table(
            expected.map(
                item => ({
                    blankIndex:
                        item.blankIndex,

                    originalIndex:
                        item.originalIndex,

                    popupIndex:
                        item.popupIndex,

                    expected:
                        item.answer,

                    current:
                        String(
                            blanks[
                                item.blankIndex
                            ]?.innerText ||
                            blanks[
                                item.blankIndex
                            ]?.textContent ||
                            ""
                        )
                            .replace(
                                /\s+/g,
                                " "
                            )
                            .trim()
                })
            )
        );

        return {
            host,
            expected,
            blanks,
            order,
            originalNodes,
            shuffledNodes
        };
    }

    // ============================================================
    // DEBUG TWO LIST
    // ============================================================

    function debugTwoList(
        context =
            getTwoListContext()
    ) {
        if (
            !context
        ) {
            console.warn(
                "[OLM AUTO] Không có two-list context"
            );

            return null;
        }

        const {
            host,
            mappings
        } =
            context;

        const pairs =
            getTwoListPairs(
                host
            );

        const blanks =
            getTwoListBlanks(
                host
            );

        console.log(
            "===== TWO LIST DEBUG v1.5.0 ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "ID:",
            getHostPrimaryId(
                host
            )
        );

        console.log(
            "json_question_init:",
            host?.json_question_init
        );

        console.log(
            "answerDataParams:",
            host?.answerDataParams
        );

        console.log(
            "userAnswer:",
            host?.userAnswer
        );

        console.log(
            "SIGNATURE:",
            context.signature
        );

        console.table(
            mappings.map(
                mapping => ({
                    ind:
                        mapping.ind,

                    pairID:
                        mapping.pairID,

                    pairTexts:
                        mapping.pairTexts
                            .join(
                                " <=> "
                            ),

                    rowTexts:
                        mapping.rowTexts
                            .join(
                                " | "
                            ),

                    currentStoredId:
                        getTwoListUserAnswerValue(
                            host,
                            mapping.ind
                        ),

                    blankText:
                        getTwoListBlankDisplayText(
                            host,
                            mapping.ind
                        ),

                    ok:
                        isTwoListMappingSatisfied(
                            host,
                            mapping
                        ),

                    score:
                        mapping.score
                })
            )
        );

        return {
            host,
            pairs,
            blanks,
            mappings,
            signature:
                context.signature
        };
    }


    // ============================================================
    // DEBUG FILL ME
    // ============================================================

    function debugFillMe(
        context =
            getFillMeContext()
    ) {
        if (
            !context
        ) {
            console.warn(
                "[OLM AUTO] Không có fill-me context"
            );

            return null;
        }

        const {
            host,
            expected
        } =
            context;

        const inputs =
            getFillMeInputs(
                host
            );

        console.log(
            "===== FILL ME DEBUG v1.5.0 ====="
        );

        console.log(
            "HOST:",
            host
        );

        console.log(
            "ID:",
            getHostPrimaryId(
                host
            )
        );

        console.log(
            "correctAnswer:",
            host?.correctAnswer
        );

        console.log(
            "userAnswer:",
            host?.userAnswer
        );

        try {
            console.log(
                "getUserAnswer():",
                typeof host
                    ?.getUserAnswer ===
                "function"
                    ? host.getUserAnswer()
                    : "N/A"
            );
        } catch {}

        console.log(
            "SIGNATURE:",
            context.signature
        );

        console.table(
            expected.map(
                item => {
                    const inputInfo =
                        inputs.find(
                            input =>
                                input.index ===
                                item.index
                        );

                    const inputValue =
                        String(
                            inputInfo?.input
                                ?.value ??
                            ""
                        );

                    const stateValue =
                        getFillMeUserAnswerValue(
                            host,
                            item.index
                        );

                    return {
                        index:
                            item.index,

                        expected:
                            item.answer,

                        alternatives:
                            item.alternatives.join(
                                " | "
                            ),

                        inputValue,

                        userAnswer:
                            stateValue,

                        inputOK:
                            fillMeMatchesAny(
                                inputValue,
                                item.alternatives
                            ),

                        stateOK:
                            fillMeMatchesAny(
                                stateValue,
                                item.alternatives
                            )
                    };
                }
            )
        );

        return {
            host,
            expected,
            inputs,
            userAnswer:
                getFillMeUserAnswerContainer(
                    host
                ),
            signature:
                context.signature
        };
    }

    // ============================================================
    // DEBUG CURRENT
    // ============================================================

    function debugCurrent() {
        const detected =
            detectCurrentHandler();

        if (
            !detected
        ) {
            console.warn(
                "[OLM AUTO] Chưa nhận dạng được dạng câu hiện tại"
            );

            return null;
        }

        if (
            detected.handler.type ===
            "true-false"
        ) {
            return debugTrueFalse(
                detected.context
            );
        }

        if (
            detected.handler.type ===
            "group-list"
        ) {
            return debugGroupList(
                detected.context
            );
        }

        if (
            detected.handler.type ===
            "two-list"
        ) {
            return debugTwoList(
                detected.context
            );
        }

        if (
            detected.handler.type ===
            "drag-text"
        ) {
            return debugDragText(
                detected.context
            );
        }

        if (
            detected.handler.type ===
            "select-text"
        ) {
            return debugSelectText();
        }

        if (
            detected.handler.type ===
            "sort-list"
        ) {
            return debugSortList();
        }

        if (
            detected.handler.type ===
            "fill-me"
        ) {
            return debugFillMe(
                detected.context
            );
        }

        if (
            detected.handler.type ===
            "single-choice"
        ) {
            return debugSingleChoice(
                detected.context
            );
        }

        return detected.context;
    }


    // ============================================================
    // OLM AUTO MENU v1.5.6 - NO AUTO-OPEN ON RELOAD
    // ============================================================

    const OLM_MENU_MASCOT =
        "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/4gIoSUNDX1BST0ZJTEUAAQEAAAIYAAAAAAIQAABtbnRyUkdCIFhZWiAAAAAAAAAAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAAHRyWFlaAAABZAAAABRnWFlaAAABeAAAABRiWFlaAAABjAAAABRyVFJDAAABoAAAAChnVFJDAAABoAAAAChiVFJDAAABoAAAACh3dHB0AAAByAAAABRjcHJ0AAAB3AAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAFgAAAAcAHMAUgBHAEIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFhZWiAAAAAAAABvogAAOPUAAAOQWFlaIAAAAAAAAGKZAAC3hQAAGNpYWVogAAAAAAAAJKAAAA+EAAC2z3BhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABYWVogAAAAAAAA9tYAAQAAAADTLW1sdWMAAAAAAAAAAQAAAAxlblVTAAAAIAAAABwARwBvAG8AZwBsAGUAIABJAG4AYwAuACAAMgAwADEANv/bAEMAAwICAwICAwMDAwQDAwQFCAUFBAQFCgcHBggMCgwMCwoLCw0OEhANDhEOCwsQFhARExQVFRUMDxcYFhQYEhQVFP/bAEMBAwQEBQQFCQUFCRQNCw0UFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFP/AABEIBgAFSwMBIgACEQEDEQH/xAAdAAACAgMBAQEAAAAAAAAAAAACAwABBAUGCQgH/8QAXhAAAQMCBAIGBQUKCgYJAwIHAQACEQMEBRIhMQZBBxMiMlFhCBZxgZEUQlOhsQkVIzM1UlVzk8EkNDY3Q2JydHXRJUWDkrLCJidUY2SCouHwF0Sz8WWUGDhWhNKj/8QAHAEBAAMBAQEBAQAAAAAAAAAAAAECAwQFBgcI/8QAMxEBAAICAQMCBgIBBAEFAQEAAAERAgMSBCExBVEGExQVMkEiM2EHQlJxIxYXY4GRNGL/2gAMAwEAAhEDEQA/APUqo4U2k7TqStdX4isaBJNZp8wQr4huDb4ZVLZGkfUvgPibinFa3EWIg4lchgrOAaH6ASvP6nqsNGETMOnVq+Z4fe3rZYfSt+IU9bLD6RvxC89xxJiQ0++Nz+0Kp3EuJ8sRuP2hXB92w/UOz7flPiXoT612H0jfiFPWuw+kb8QvPT1lxT9I3H7QqesuKfpC5/aFPu2Hsr9BnHiXoX612H0rfiFPWuwH9I34hee/rJif6QuP2hU9ZMS/SFx+0KfdsPZMdBnPmXoR62WH0jfiFPWyw+kb8QvPf1kxL9I3H7QqesmJfpG4/aFPu2Hsfb8/d6EDiywnSo2faEXrZZfSj4heevrLiY1GIXE/rCp6z4t+kLj/AHyn3fD2Pt2fu9CvWyy+lHxCo8WWX0oHvC89PWjFf0lc/tCqrcQ4rUoOjErsO8qifdsPZP2/P3ehnrZZfTNPsI/zVHiyy+maPa7/ACXmu7ijGWuIOJ3gI8ahVeteMj/Wl376pVJ9Ww9lo9Py93pR62WX07P94/5Ketdl9PT+JXmt624z+lLn9oVPWvGf0pc/tCn3fD2R9vzjxL0p9arL6ZvxKnrVZfTD4leanrRjP6Wuv2pVjivGRp99bo/7Up92w9iPT858y9KxxXZj+mB9/wDmoeK7I/0oHv8A8l5qetmM/pO7P+1KnrZjJ/1nee6qU+7YexPp+UR2l6VetVkP6YfFX62WX0g+IXmr61Yx+k7z9qVPWrF/0peftU+7YezP6HZ7vSn1qsvph8Sp602X0w+JXmp604z+lrv9oUJ4pxuDGLXXl+FKt92w9k/QbPd6XDiqy+mb7z/mp61WI3rNPvC858Kx3GTTzVMUu3T/AN4Vnu4hxRp7OIXXvqFW+66/3CPodnu9CfWuw+kb8Qp612H0jfiF56+seK/pC4/3yr9Y8U/SFx/vlPuur2Podnu9C/Wqw+lb8Qp62WQ2qiPaF57+smK/pC4/3yp6yYtyxC4/aFR911x4hMdBnPmXoO7iyx51B8Qq9bLD6RvxC8+TxFizt8QuP2hVesGKn/WFwP8AaFPu+Hsn7fn7vQf1ssPpG/EKetlh9I34hefIx/ExviNyR+sKL1ixD9IXP7Qp93w9j7fn7vQb1psfpB8Qp602P0g+IXn6OJMT/wC33P7QqHiTFP0hc/tCo+6YeyPodnu9AvWqyH9KPiFPWuxO9UfELz99ZMS+diNz+0KtvEWIu/1jc/tCn3TD2THp+fu9ADxVYR+Nb8Qq9a7D6VvxC+ATj2In/WNz+0KH7+Yj+kbn9oU+6Yeyft+Xu9AvWuy+lHxCnrXZfSj4hef/AN/8S/SNz+0KtuP4l+krn9oVMeqYex9BlH7ff/rVZH+kHxCnrVZDXrB8QvgP7/4iP9Y3P7QqHiDET/rG5/aFWn1XH2PoMvd9+etll9KPiFPWyy+lHxC+A/v/AIh+kbn9oUi64kxJlEubiNyD45yq/dsPZH2/L3egPrRZfTD61PWiy+mHxK83jxVjM/lW7/alV604v+lbuf1hT7th7LfQbPd6RHiuwG9Vp9p/zUHFVi7aq0ew/wCS83PWfFjvil2f9oVY4nxYbYpeD/alPu2Hsp9Bs93pH60WQ/ph8Sq9a7P6UfErze9acX/St7+1KnrTi5/1re/tSo+64T+kx6fnPmXpF61WH0rf94K/Wyx2FUfELza9Z8X/AEpeftFtsE4kxStmD8TunAbTUKfdMPZP2/L3ehp4qsBvWaPbCscVWHKu33QvgZuP4lrGI3HveUQ4gxIf6wuD/wCcp91wj9H2/L3ffHrVZfTj6lPWqy+nH1L4H9YMS/7dcf75U9YMS/7dcf75U/dsPZH2/P3ffHrVZfTj6lPWqy+nH1L4FdxFiQ/++uf98om8Q4hlE39zP9sp92w9j7fn7vvj1psvpQ73hT1psvpB8Qvgg49iLtsQuR/5yq+/eI/pG5/aFPu2Hsfb8/d98etViN6gj2hV614f9MPqXwSMcxEH8oXJ8usKL7/Yh/2y6/aFT911z5hP0GUft96O4psY/Hj6lQ4psSPx4+pfBf39xA//AH11/vlV9/78afLrs/7QqJ9U1/qET0OUeJfe3rRY/Sg+8KetNi3+lA94XwR9/wDEP+23Z/2hVjH7/ne3TfbUKj7ph7I+izntb729a7L6YH3hV61WX0jfiF8Dvx6/cCPl9zr/AN4Vz9TiXFgTGJ3nej8Yn3TD2W+35f8AJ6M+tVj9IPiP81PWqx+kHxH+a84vWTFv0neftSp6z4sP9Y3h8+tKfdMPY+35e70d9a7Ef0se8KxxZYj+ln3hecPrPix3xG8H+0Kg4mxU74leftFePVMPY+35+70fPFtiR+MH+8FXrXYfSt/3gvOL1kxQa/fG8P8AtSp6z4r/ANvu/wBqVP3XD2VnoNkeJejnrXY/Tt+IVjiqwj8c34hecfrViv6Ru/2inrTiv6Ru/wBoqz6ph7I+g2e70bPFdgNqzfiFPWqxd/TD4/5Lzk9acX5Ylde+oVR4pxc/6zuR7KhVY9Uw9j6HZ7vRwcUWP0wPvU9arH6QfEf5rzi9Z8X/AEpdftSp6zYr+krz9qr/AHTD2PoNnu9HfWux+nb8QrHFlhH4wHzzBecfrVi/6Quv2ip3EuKu1++V2D+tKn7ph7H0Gz3ejbuLbAHV4PvH+ajeLcPJ0ePiP815w+smLt/1jeEfrSi9ZsVI/KN4P9qU+64ex9Ds93o962WH0g/3gr9bbH6QfELzfPEuK8sSvP2hVesmLfpK8/aFPuuE/pMdBnPmXpB62Wf54+I/zU9a7DnVaD7QvOL1lxf9J3n7RUeI8Y/SN2f9oVE+q4R+k/b8vd6PetVgf6VvxCnrTYfSt+IXnD6yYwP9Y3f7QqesuL/pK8H+0Vfu2Hsfb84/b0ePFNhH41s+0IfWqy+lb8QvOP1kxcf6zvP2hV+s2L/pO8/aJ93w9kfQbPd6OetVl9K34hT1rsfpmj3hecnrPiv6TvP2pU9acV/SV3+0Kfd8PY+g2e70aPFVgf6Vp94U9arBuvWtHvC85DxRip/1jdn/AGhVHifFR/rG7H+0KfdsPZH0Gz3ejrOKrFwJ65p94V+tNl9KPiF52YbxPij6wBxG7I/WLcesGIfpG5/aFPumvLzB9Ds933162WH0w+pT1qsT/TgfBfA3rFiP6Ruf98qesOIfpC5P/nKfctXsmOhz/cvvn1qsfpgfeFPWqx51B8QvgX7+4i/UYjcgf2yoMfxIHTELk+2oVP3PXH6W+hy/Uvvo8VWAE9YB7wh9brH6cfUvgj1hxI//AH9f9oVX3+xH/t1f9oVb7ph7KfQbPd99etVj/wBoH1K/Wmy+lB85C+BPWDE/+33H7QqHHsS54hcj2VCq/ddXsv8Ab8vd99+tNkP6YN94U9arL6YO+C+AzxDiTdsQuT/5yqPEOJn/AFhcj/zlR92wjxB9vy9337602X0g+IU9arL6UfEL4COP4l+kbn9oVX3+xL9I3P8AvlTHquE/pMen5e77+9bbD6T6wp612J/pQB7QvgH7/wCJfpG5/aFA/HsS/SNzv9IUn1XCP0n7fl7vQL1psBtVB94Qu4qso/Gge/8AyXnHiXEuLMunNbit0ANh1hWIeJ8Xj8q3Z9lUqPu2HsifT8vd6S+tVl9MPir9bLL6UfEf5rzY9ZsX/Sl7+1KnrPi/6UvP2pT7vh7KfQbPd6Vetll9IPiP80J4usgfxo+I/wA15q+tOM/pS9/aKjxNi5OuJ3v7Qp93w9k/bs/d6WN4tsj/AEg+I/zUdxXZH+lA9/8AkvNRvFGMN/1peftSr9a8Yb/rS8/alPu2Hsn7dl7vSn1rshr1w+KnrfZfSj4j/NearuLMYc0j76Xv7UpfrPjP6TvP2hT7vh7I+35e70s9bLD6RvxCnrXZHas0e9ea3rXjH6TvP2iB3FWMk6Ype/tSn3fD2T9vy93paOK7Mf0wPv8A81DxXZn+mA9/+S80fWrGf0teD21Cp61Yz+l7z9oU+7YeyPt+Xu9LfWqz+nHxKnrVZ/TD4leaQ4qxmfyveftCi9acZ/S15+0KfdsPZP2/L3elfrVZ/Tj4lT1qs/px8SvNT1pxn9LXn7QqetGM/pW9/alR92w9j7fl7vSv1qs/ph8SrHFVmT+OHxK80XcU4yD+Vrwe2qVPWrGR/re8/alT92w9j7fl7vS/1os/ph8Sp60Wf0w+JXmh6141+l7z9qVPWvGv0veftSn3bD2R9vy93pb61Wf04+JVjiuyH9KD7x+9eaHrVjP6XvP2pV+tWM/pe8/aFRPq2HsT0GceJelx4qsj/TAe/wDyVDiqyH9MD7/815pt4qxo/wCt7v31Cr9aca5YtdH/AGpVY9Ww9lfodnu9LPWuyP8ASj4hV61WX0w+JXmp6043+lbr3VSp60Y1+lbv9qVf7th7H0Gz3elnrbYfSt+IVjiuwj8aPiF5y4VxditcGnUxC7c4czUWybxJio0+X3IHnUKfd8PZf7fn7vQn1rsPpR8Qp612H0o+IXnz6yYr+kLj9oUB4lxYf6wuP98p92w9j7fn7vQk8V2H0o+IQ+tdh9K34hee/rLip3xC4/aFV6yYp+kLj9oU+7YeyJ6DOPEvQn1rsPpG/EIhxVYR+Nb8QvPX1kxL9I3H7QoTxNigOmI3P7Qp92w9kfQ7Pd6Fniuw+lb8Qq9a7D6RvxC89fWbE+eI3P7QqHibEv0jdftCn3bD2PoNnu9ChxXYcqrfiEXrXZfSj4heeQ4mxIf6yuv98q/WjE/0ldf75T7th7H0Gz3ehXrXYfSN+IU9a7D6RvxC89vWTE/0lcftCp6x4n+krj9oU+7Yex9Bs93oT612H0jfiFPWyw+kb8QvPccSYl+kbj9oUL+JcTymMQuZ8qhT7th7Jj0/Of29CvWyw5VG/EKetdl9KP8AeH+a87L7iDF3Wv4PE7tro1iotAOKcbbmBxa9kf8Aep92w9lo9Oy93pj63WAOUVBPtH+aI8V2IOtRs+0LzSseIcauLkD76XoA3PWroBxJigABxK599Qp93w9ifT848S9DRxXY8qo+IV+tdl9KPiF55jibFB/rK691Qqes+KcsRuvfUT7vh7M/oNnu9DPWux+lHxCjeKrCoY61vxC88/WfFTviNz+0KjeJcTYZGI3YP6xPu2HsfQbPd6NWt9Rum5qb5Z4gyFms7o/cvwv0YMYucQ4NYy6rvuKmZ0veZOkL9zboABsva15RtwjJ5+ePy5qWl4pMYTUMTP8AkV55cSfygxH9e77V6GcU/kip/wDORXnnxH+X8S8q7vtXi+qz/CIej0P5zDWgbq4VBQmF854evPdcKa+KrMpmQoWVUQrDtFSFJCkKKIik2V5lSomEQuFREkakeStQ6CUadmoxa2DXB7RJO+qwsgadByW+uKYrUnCNQFondkmd5ULREJCiouhV1nklLdoFCkIes8kQMiUpEzCi0FTLG0hWhL45JSnZeU/nFVk8yp1nkp1nklKra4nmipsdUrsaNjuUvNkA5rZ4XQzB1Q8tgpG1pUxTphoJ0CPkha7SfFXmUULiVWVTMpmTja8QtENkGZWHwFPEyiBqEShD55K8ympUpIVqsytSUNpceaKXeKBroU60eCJEZO6gBCEVAeSvrPJF4iBAmd0evildYBGiIVQeSd1ZiIHr4qw6OaHMhOp5KYtSoMLsx3VlumhKUNPBEHwpm6RxiBQRzSL3S3KcagAOix7yoDbnRUqRzfaJPaKkHxRBpEqHdQ6Ax5qR7firUUwioVHt+Kke34q1FJUJH/yVtsCkZzK1GZbfAjIeEVmIbkCRMq29k7oG1BEQi3UwpQi4gboescpBUyq9QUuS7miBgIA7RTUrMoebzVgzzSjIKsEyrxEUmoN96mYfnFLmeaiicYlExEnZx5JbjLihUCRjStRC5hTOQqVHQq0+EwjnSDtsucqGS7+14ro3CAdOS5yp2S7+0s1/4hj/AOSpqP8A9VQdorEnki3GF/8AzdC4SP8A3Re5URKm5OMAjzPxV+8q4UypcpqITKqhMkeCEiSlydlASrAjzUAhEAXFLOytPBSB4IiwgIUuTsDL5fWrDYM/vRyPBUlyVCSYVRr4+9WollQoieX1qsnmfiiUS5RxhWX2/FTL5n4q1FEzJxhURsSpE8yrUVTjCsvmfipl8z8VaiJqC49vxVx/8lXlUyqxUKUI0nUwryqOENKqVDKwuBdtC32nj9S0GHfxtq3oBPNTDPLsJUoorREKT3TXxUcdFFTleohERCZlMyE7IZVlzc/kqzFLlXBPNU44+xQiSeagmd0MwrDoKpMUvGMUKCpCrrPJTrPJTE14TxhcIHjbXmi6zyQOeCR7VEzMpqHO4x/HXrBWdjH8eesFVKhcq4QzGqtrw5CoUpCirMiOMKduqVkyqQ4wimviVFEOMByeZV5QrQl8HZDjC8vmpl81XWeSgfKHGFhsc1eviqLoVdZ5IcYFr4qIes8lOs8kOMLInmpl81XWeSnWeSHGF5fNTL5qus8lOs8kOMLy+amXzVdZ5Kw6VBxhAI81ce5VmVCoCYhE1C8vmVMo/wDhUzKZlKKgy2rGnUbBjXeV0LKmdoLdZC5eDAg6hbzCLkVGZTu3dGdM/OVR1UmVEKUpHmVDoEPWeSJioSFNfGFWZWNVMJmlETzUAhWoiqKKKKAWngqJ8gpmVIlDryVQFaiJ7BLJkSdeS5/EaJoXBgEg+K6L2JFzai4IJiUOxOG27WUAdQ5Z2UFBTZ1bA3wTMyJ7KyBURl20V5lCZUTJ2V71WitQtU4lw+uPRUMcIM01zP197V9ANEtC+ffRUcPVCn/af/yr6DZ3Qvt+k/ph8xv77Jto+KfyTUHP/wBivPLiI/6fxMc+vd9q9DOJ/wAmVvZ+4rzx4i/lFiP6932ryvVPxxd3Qx/OZYA2UcoDqVcr56XqRNhhUiJ0QyoTYgQrQSiB0RMStSYUlU4oT4WCJVOMlDKkoz7jGyGdUUoCdUWEWjcarS4rT6urmA0K3AdrCx7y2FZjp5ahTS0ZTDQ5irSx+De4HdXnUJuxSE1hGUJCIPgQoR5OOyW7dVn0KEv1QoSiDOp1iJNpMNWs1o112XR29DqqTQBvutTgtvnqF7uS3QfppsrUrYiIgKphQGVcgbpRapCkhXmBVStMYTGUwkhQK1QVk8rE1WVTVaUJKrMfAq5UVeIKUJOqIHREGynFWwBwCvMEWRW1oB1TityLJkaI2A+CJwbBjdW3dTEUicrWAVEcoTupRat1cK2q1JYHAkHRIumn5OdFlJV1/F3Kk9kOZIdKgBhQv1KrOs6axla1JhVnUDpUpmaXKrMFchVI8ERyFlHgtrgYgv8AJavOttgPa632oiZtsmeKa3VQU4ARNEHdXrtatwipETohS5RawAqUUlVotCSFASUTRPNXk81ePCAKI8imRSXQcp8EbW6aq5UlLlFqyhUWDRFKkqO6LDVADSfALmKur3NjXNsupOojdLNvRJksGbxVeJbmMjvzSrDHx4Lpvk9L80KfJqX5gTi05y5khw3kqe4rpxRpN/owVOqpfRhOJzly/uKk/wDyF1PVUvogp1FL6NqcUTnMuXmVF0bbSlPcCZ8kpfmj4JxRylzCJhgrpRa0ebB8FfyWh+YPglHKXNOcMpQAztK6gWtD8wKGhSb/AEYUUcpcxkd+aVUHwK6b5NS/MCv5LSPzR8EpbnLlyY3BUBnkV05taQ2YD7lG29IHWmFNJ5y5n3FTXwK6fqaP0YV9VS+iCcTm5flMFSVv7y3p/JnOY0ArQDzVE8klSJVHvIi6AEpPJUQpKov0Q50o5ClSVcqShySVTtWlXKo7FQcmThoPytq3zQQtJhv8cat6r4xamU2GFIKJRXiKUDEKoBOqt26pSWhAhDlRKItYcqkIlELLdoUMprmyUOWFFLcpDKqUcSplUcTnIJVEGQfNMyqiIj2pxTylzeMn+HPWFKzsY/jz1gHcKs41C0SvdC6RsilVKosmYeKoqpQl8FFOQlC4Dmqa6VT9gpo5LzjxUzjxS1Eo5GZx4pbiCSoolHJJVF0K5QuSjkmeUUoRuiSjkrMPFXIQKZ4VTkKQpIPNDMqTCHIcqSgzqZ0OQ5VZiEOdSZUpibG13ihnWQqUU0sLMVWcqlDslC8xT8OuDSud4B3WOEJJGrd0pk62k/rBI1HIo1hYXcdbbDxGizM0qFbQiVWUK5UlQhWUKiQDCrOhJkqYTApCkhDKkqywpCkhDKiigUhSQhlSVCtjmVFTVcqaQirMArlLcVFJochSQhB0UQkUhSQhUUUgRKqSqlSVMdh9b+imD6oM/tP/AOVfQre6F8++in/I+n/af9rV9Bt7oX2/Sf0w+c3f2S0PE/5Mrez9xXnhxH/KDFP17vtXohxTphlX/wCcl518SOI4gxTX/wC5d9q8z1SP4Q9DoJvKWA3ZSYQzDiFN14NPTiOws0q0CkpSaGqCGUQ2SkxCnEg6Kmkk6o1EpKveofapChGiUdgohshUlKUGqdMIZMqxrpKrxTTSYhb9VWzjZyxoW6vbfPTMawNFpB2XOadwqzCYWoooq0IpCiiUWojRWGdZUAUgexZOD0flNRz3HRpUxFrU3NpT6i2FPmFkN2CHfU7qgTMK/FmbBI0MICDOplQqoTjIYO6qVjuqlaIoENlAha5EpSJqjlWysalE2obolICkIWg2RN3QtRgQipjVaFh0MoplBIUUURCIgNFAArUWWiiiimJLQ7LGvP4u5ZDzDSse8/EVPIJONpc03dFCFpEqyVktE0soBuVakBWpMza1FUBTTyTiGgaLa4D+MetSCFtuHj2qpPuU8VMm5UUA0UWkQp3RRRRTxWtFWWVaIbJxLU0QjbuqUUcSxqIJUlWiKRKKKKK1IRRWBKuAlAVEUBSAlJoKIbKQEQAhKQW5slRrYKMiColCjshRqoCgCiGykBWiLRRRRKLRRRRV4logO6NVATiWFWN1cBSFaluSQrUUUSm2Ne/iH+xc43ZdLcgG3qT4LmNifaspxTErduqmFIlQNBOyrxXWSCqhUQAQrgJxEhSFFFahIUOxU5qnaNKmkWzcL/jrFvvnLQ4V/HGnyW/jVTEKzKKKKKeKsoqOytSJTiAUREaIVFJtFFFEotFCJUUSi1FsBUiJ0QyPJKLRLfuPamSPJLfuPalJiXO4v/HXrBcs3F/485YLu8q3+lolSikIXSOaU05CUhVIQOOuiUrQi2Sqc2FbHbyrdDgomFZ7FqIXiFSjiDVO2QqbpxTHdTUQ3QmAo1wlKTRkKKswUzBVQuFMkqswUz//ACFFSKLcpVKVH6IQQQp4ymhQpCAmAqzHxUTFImKMhQIQSolJiaEogULsqlaxqHZAHiUWcIssKnIM48So05ifBFOLPwa46mvlmAVvc5bpMg6rk3HqyHNMEFdDY1xXoNM6qPMq8WXnUzoDoFanjKsxQkJ3UlVupjGSFqKoCkBTxWXMKs6kBTKPBOItQboJRDZWpQTuSGYUcTKoalVoXmlSFIVqYhaFQpmhDKimiRZ1M0oYVbEJSKMUQg6olNIfXHop/wAkGf2n/wDKvoZndC+efRP7XB7J/Of9rV9DM7oX2HS/0w+c3f2y0nFYjDK3/wA5Lzq4l/L2Kf3l32r0U4rM4XW9n/svOniV3+nsT/vTx9a871T8Id/p/wCctf8AOKtCNZIRAwdV4L14iUhSFeYBXmCg8BRDZVHmqzxoiBqIQ+eSmZErOgVFyhdogLkRYsrvBSCq6xyIOka7oqqNVMmbmRCLMFC8DkUWgDm+crR3tuaFVzzMFbzNJWPeUxWpGRsqzA0qiEvh5bEKB8qtI8iUQ5woagCg8LLS8ZRuVvbG1FKi3KIkarWYbRNes12zQea3zA5jCJ1VsYmC5WNlQ7ytVGqurY4mFMqmZQGVJaxtCvKqV5kosIZCY1uigIPJXICgtMqsCFAZUQtFFFeVC0DYRK8qpC0RM3VBpKIAtKmpLEohNQDkoHzyVoj3RI5UzKlFPFC8ymZUrAlOKUPaEJF1rb1fYnnsiUi60t6vsUUm3LM1lMGyBghpPimBphYVKUAlXlUAhWtI8LWotlV1fmrJgTCrrP6pQteVbfAh2XrUrb4Fq2orQrk3LTLQoqb3QrVqURRRRWotFcwqUSixAyrQgo4lKLUoryqZUotSpxhFlQuEqYLRjiZRgoGNIlEApRa5UlSPIK8vsRFyvKpMKZlSLWhMqKKKJLRRRRRSJRRRRKQiiiiUUiiiiUUiiioHVBaihEKIIoqUUxBcQXcN/gz/AGLmurGpnmunrkG2f7FzU7hVyioaYllsFSIRlhPMKgNYWflcBaSpBTS2AhkeCUWA6KhqFZMqBuiUWrmoROivKVIjVQhlYUf4W34LoFoMLbF234rfq+KkoorhTKroCTCrMrc3VURCgQmVSiirRaKKKJRaKEwoqclFqJkIcqJRACEmSPajyoS3Ue1Ew53GBF85YDhrK2GMfx56wHLKfK0BVFsoo8wpCsuDqipkUh/iEQmNd0VuSywg6KoI3THBxOhQ5XHchEAcJQpjmGEGVEwpDmhMyeYQFuqJtUZlAyCrAhWiLATEK1C0mFeVTUJtSirMpmSoLU4SoBCmZTMoLWdd9lThGypztCoHgb6qswWIbKpPgq6xWKg8FWk0sFU4Soag8FBUHgoA5Srgq+sb4FTrG+BRFyrJ5o2MjWUHWeSIVQBspqS5WW6yszDLk0a2QxlKwusBGyrrercHfYo/ZcuoO4nY7Ilj2dYXFvTPMLIjzC1hHlIUARF4HJUHt8EICZHJQEq3OE7KswRNrUQ5lMyFqhXJHJXmCmYeaKqiVYEKZlWZBZVoZVz7ETAVFWZWNUSsCVMuoUaoTqEJXlVocymZSq+vPRQbl4PZ/af9rV9Ct7oXz16KDs3B7P7T/tavoVvdC+w6X+mHzm7+2Wh4q/Jdb2FedPErT9/8S0/+7evRfir8l1v/AJyXnZxN+XsR/vT15vqn4Yu7oP7Jatmg95RSqER7yqdC8F6/JZOihIQwooRM2uT5qtUQOikhCFDRXIlU4iVUyUTIiZCEjRWN0R2RUAGiIbKSFJCLLVOVypKJAQYVFpc8AjsoyVcorLnsTouoXBMQ081jAlbzFaIuLbONwtEBl0O6rki6XvzV9Xm0GpOwQg6rOw6j19cDwEqseUXbaYbQNGgwFsO5rPhLYMpjwRZ1okUKlWdWDKKLAJVhpB2VB0K86uLhRVmlWgJphXugRDZKsEDCuZQq27pGIsqsxVqK9AsxVgygRDZOINhA3VlwKBRBThJ0RtBA2VN7wTJQQDRREDoqO6mBStu6pWN1Mi3iWlY95+IqeYWQTose8/i7lUcy1p6saJg2UZ3SosV0UUUQRXPkFSiCLb4B/SrUStvw9vVVsUS3DdlapuytaKyiiiisqiiiiCxumDZKzQUefRAaiXnUzoDkITuoogtqJC1WgsbopCB2gQZ0DFEvOjaZCC1FFEEUUUQRRRREwiqYVoXIlchSQhUQFIVDdUjaBpJA9qtxUR2ig1EhM6sv0bBCU/NTOUiAootTjogkyhfUj5wZ5laDDON8JxfGrjDLOuK1xR0fB2KcJnwrOURPdvqxPyZ/sXOF+RrnPhrBqXHwXQ1n/wAHf7F+K9LnFTXVsG4Ss7nqsSxiuaXWUz+EotMa+zQqcdOWc0Z7YxiKfpFK6o16fWUKratPUFzDIkGE3QAFfmnDVpbcO8cMwjhi4q1sBtqZbdsruLstfLDoJ5F0n3r9FoklrATLmtAJ81XdpnVML4ZcjnHQpaN+yBZNQwrGytRBFDsVFDsU42MvDP4432LewtFhul232LeZ1MRSmQxspKDOrmVZELOpQu2UzQqLpRMqUUURVFFFEEVESrUJhBWU+CqEWZSUq0wFC7l7USF3L2pVLQ5zGP489YBWfjH8eesFYz5WVr5Ka+SuVJRHICiiiJRRRRBTtigynwTFECco8VR0KJCd0FKK2qOQUooogrKEBGpTEJ3QAorduqQUdkMI1UoBGynNQFTmq5NZ8IoooqKoooogiikqStQTVTxMBRpRAjMJWc+VZZmEXTqNYUjsTC3mbWJXLNcWV845aro6FXraDCO9Ctigx0lUJjYo1FYU2VaikoIqkKE6IUBZx4qZx4qZVMvmggIOytUBCIboKIMIdfNMJ0QygGFY2VyqBRMKcYKgMlQ7qDdEyJQaqidFGbqVX156J38jm/2n/a1fQzO6F88+id/I5v8Aaf8Aa1fQzO6F9h0v9MPnN39stHxX+SKn/wA5FedHE38pMS/Xu+1ejHFWuFVvL/Jec/EjwOIsQkSflTwvN9U/CHb0P5S1yimcEnTmpmC8N6UeEUUzBTMESiirrB4Kw4FBFFMwQvfA0SrBKJfWEo2qvEWooorCKKTCkyi0IoVCYEqusHgiVbtM81ocRtzbXE/NK6AuBAB2WHitEXFEECSAg0OQNMjmuhwe16ilJ5haSyt3V64pxIB1XUMb1YDRsAgYpCGVJQFCiiiuoiiiiCxuiQjdHLUFgaK0EqSgNC5W1WACdUFt2VqRCiCKhuVakhupCsDUVCq1+whEyHGIRWVKI3NAB0QIGjZRQbKIIooogh2Sbv8Ai5Tjsk3X8XKDnWd0qKM7pUVOLVFFY3RZRATwrIFEUBSApQDKtxgAgVFqmrb4GI61TA2zdlaBpRnZSSiioAyjgJxVXAUhRWBJRZUKQic0A7KQEVnKgwpCIASiyDwQuy1EUBSAgFW3dEGgq8oHJTAEiVWRMgKK3ELyK8iNROIpohXCiicRIUhRROIkKaKKKJxQFyr60cBxMmABJK5HpN6Q8P6M+Ga2MXwfUyEBlFpEvJ5LTHCZ7QznZU93Tkw5XnC/Buj/ANKrBeLsXdh+I29TCHvcBRdVIOclfpvHHSFhnR9w5VxnE7hj6GTNbtpb1Vp8jI+bi23E3Ethwjgt1iWI3FKlb0KZMucA6o7kIXwpx104cS8aY7cXn3xq2lkHkW9JoPZbMD7Fg9JfSnjHSji9a6xCu+2sSfwFnTd+D/8AMuPIBA0gDkvS1aMcfLkzz5OzwXpu45wI0Ta8QVHMDtWOpkz5Sv2nhf00G0cLr0+JsMecRY2KJpHSofM8l8u1aQeYEgnzR0RlcGO7WnPVbzrxmWT9Q4m6eOMeP8QuGU784ZYPJa22awzlP9fYr9a9GrD7q/4E4rxwPNxc8NV3Pc2lrUqta2SvnDCmstbSpUI1OxK/dPRD6ecC6HsZx3DOK2uZg+MhwfcQHAZhB0VM8InHjB+30ziON29HhWtij3htMUc5k7GJK+AuJePr/GOOa3ElN5+U2tw75E4HZrSI/ev3r0h+lvCuHsBrcJ8O4iMTbfuNa3umEaUzq5p92i+W2hrKDKdIkNaOfnus9OHy2mWfKKfXmA8W4Ze2djxxg9NotMS6uji9ButSnVyhodHgIBX6pbV6dzTbVpuztfrn/O8F8F8D8fX/AAJjLbu1cKtpU/BXVrU1Y9h7Mx4gL6h6IemLBOJb9+DiuKVTLnotqGBryCx6nROXdpr2cez9eOwVJjac5pzAgxHI+aAtOZeROPF2xPJHbIRsrViIUrKUOxVnyQu7pQZeHfxtq3a0eGGbxq30BESHP5KTKkBREIorAlWR4IBUVwqQRRDKIbIIqcod1SCIRuiVQgkKncvaqeSCqBJOqiUw57GP489YKzMVM3RJ3WE5VlK1EMqSqilFXWDwVgyJQRRRC8xCjjYJRLzHxUzHxSIoUpCio7KRR3VKgZVp5EUUJhA6oq8UjQndXmCEuEqyEOyWO8jzhVCCjshRHZComLWhICkQohJ1UcUiUQypKcQSiGVJTiKJzIZc3RNAaOSuWqnEKaSd0Q3RdlX2U4ijoFscGr9o037Fa8lpCuhVNOqDKvjFDqVEqjWFagHN3RAmFYW7dUoogiimymYIIopmCmYICao5D1gCrrAUFqKFwCrrB4ILRDZB1g8FOtHggYqcgNVQPk6oLUUzBTMFbiPr70Tv5HM/tP8AtavoZndC+efRN14Pp/2n/a1fQ7e6F9d0/wDVD5zd/bLR8Vfkmt7P3Lzl4kP/AEjvxH/3LyvRrir8k1vZ+4rzk4kE8SX/APeXrzfU++EOvpJqbhrw3MJ8z9qnV+atoho9/wBqteJMPYqA9X5qdX5olFFFKyhVkCsmADG6tKKD1fmqc3L5o1ThKFAGphMAhCGEFEpKRRRRRStwpzcxUDcpVqJSbhCJVZQrUUxEFwHq/NU5stLRrKvrPJWJOoSYRZNjZi1L3RLnGdVlNEE6yqzHmra7VRRY1EOZTMrVBY8yIQRukyrDoU0g1UhaZREwqiKKsymZTAYAPFUTBQh0q1NAmlG0iUsCdihbU/ClnMCUoZEhSQliSVeQ+KUDUIlRRFbW05dgjY/XYJasIGudIQKtVaFmjZVOqsbIfnH2oXAwJULVAYUlETPZMnmkXeluU8u0SLzW3KVKly5xugKPKEDeaYpb2rLCtUTCmZQhap2igcqcZKUIDC3OA9oVVpVuOHhrV8FbGES3DacBEBCvkPYor1CEUUV5VKA6oh7lYcPBTMs+KnKULvFQEHmhdJKoAjmlIM08VfvSwSVcHxVoxLXHmpB8VaicS5RoKIAoQYRAypiILlFFFFcuUUUUQuUUUUJhC5RRVmUzItErUZ2nAeJhVOiwcexehw9gV9ild4pMt6TnBzjABhTGE5zUK5Z1DSN6TcG9eanCrqo+WdQaznfmgEyD8F8f+kV0qO6TOLqlralwwXD35GgHSo8aa/WvznGOknF7/inF8etLp1C4v3PALj2mMkiFqbNx+Ty85nOM5p3nclephpjCpcOc3K3NbBkkHk6TLfYVm8Rca43j+HWWC4litS8sLeOqpVNgPCd1izG31rW3D/4UI1HPRdClMkV2nQAZT3m8imNcTCw7GnnGY7LNya6aBKEjUFU101mgakookeEKsOb1l4XHZolKgbavVFvasp+9YVF7XU3kgO8nAOA9xSsQuS6qTyGyw6Fcim8bylUBdatp1czZJiASSYHkqrXXVGHH3p+YZCToVrqzflDiPDmUGQ0tqDkQd/NFSu7iyvaN1bVjb16JllVuhCw7WpDywrKqNBkEAjzUz3ipTHl9adA3pADikM4ex57aGJUWjqrg6CsOW/NfuuaYMeZ9nkvNm3rVrW6o3NGu6nWoOD6bgYghfaXQX0pjpE4Tptr1IxK0GR9Nx1IGx968zqdMVcQ317Jun6jIQndLzFMAMLzHda2qO7pUGh1KtwhpQtlYU3Ndg+AW+Whwp2W7A8Qt8rxFisqpEqIU1AHNBRtKAsJKLuqJiBbjogVkyqVBWVWNFFEEIlVlVqEwgoiFSsmUBfHJBHtlLJLT9SYXShJGntQunOYrpduHgsJyzcYd/Dn6LBJlRMdk2pFlVDdFKpSS8oVgQrjzCpTQiGpsFbnZShc7MrRAFRQ6KsyiYFZlCZVKKKEAhRRW0gHVBUwgc4KPOuiW4EqQSrKrVZlFCiyTuiAgKsymZRQh2QqyZVKYSiE7okJ3UloooqJhC1qIcymZCxKIcymZVosSiHMpmU0WtQiQqzKZkotuMEuJmi7caraAzsuVt7g0qzXjQnddNSqB1FjgDBCUWYooolFoRIQ9X5olEpNwHq/NTq/NEolJUGAKFgKtRKVDkHiryhWolFqyhTKFaiUmEDQFRbKtREh6vzU6vzREwEPWeStcouH2B6JevB1Lzc//AJV9Dt7oXzx6JX8jqXk5/wBrV9Dt7oX1nT/1Q+d3f2y0fFX5Krez9xXnLxIY4kxCeVy9ejPFX5Mrez9xXnHxQ6OJsT/Xv+1eZ6j3xh2dLH7YQcIGv/yVMw8UpplWvHmO71YmzMw8VC4eKWoopNkXN71FanT5OKzJHitFj8sdQe3ks7Cbg3FtmcZISkWz5CmYBLLojzVZpSkcjMw8VMw8UtRKORmceKmceKWolKUZnHipnHilqJRRmYeKouHigUlSUr4prD2QlypnhEwYXAc1YeJ3Ss0qKKWPzt8VJCS3vBMUgpCsaoFeaEBbKwZKFplEN1FAlFUq1ItqI7oWojuhJdWoKTC6dY0CwsKrm4qVHu9iXjdV0MpsMOOqHAZAqBEW3TdweSYDKWO6iahaocibtqrUlEJKtqH5wRjZSLKiikqYi1MjRshjX3ohsop4qoooodkjEUSIKVd6W7vJM5FLvPxFT2KZ7Dl2uMlMkpTd0eZZtrGJVpeZEwyULEooohaLc8P7VVplusA7tRXx8qzLc8goqGytaUryQbopCFRKWtIURDZCd1KtQiitqjkVUxGgG6NT4QikKIhsk9wMKxurUUUIoqOoQ5XK1BkKlM6kyq9xFTlaidwOyrMAjOyS/dWolA8F7ddDsvl/0wuloUrWnwlhtUB1b+MuY7aNV+hdPvTnZdFWCVKNnUbVx25b1dOkdcoO5Xwji2J3eN4hXvrus+rd1XF76jzO/gu7TqnH+UsM/wCXZhuf8pcakBgdqG+C29qP4OyNYC1J0pggQ3kfFbXDHZ2R5Ls8suMRBrjAPsWnDi9zyd50W7qs7J9i07GfaomaVpn4fSPycaLMuKXV0mSIJTcLt89sxBiFSb3qfzNFZExTCuHdVSJOiOzHVUC86OP2JN1+FrdWnRLQ3wUoYl7UOUn4JNqSGEu0nxVXT+vrCm3kU4j8EGDvIKq1s5yhEyhDfMqUaGbVZtOjLAg1NejkJcN022d1zSHbgLKq2+aVgud8nqAeOiDKp0spkwv0zoW4hPDGLNxKgxxeD+GoN+c0mG/DRfnNMdkGJW04axZ2AY3a1usDaTnTUafA6D60yxjKKkx/jNvvqzu6VWhSqOe1vWsD2ydwVmwQNRC+O8T43xXFekvhm0o3talb0q7Gtptdo9i+xWHrKTCdyOa8PfqjVlUO7VsnOO4YzHcgDeFq7XiSwvsVucMt64qXduAalOe7OyzcZxK24fwq5xC6IFG3ZndK+e/RsxG44p414wxitMGo1rNfm6kfYmOqJwnKUznMTT6UwvW9aF0ELnsFePlbCdyCukWWMdm4FCYR5ELmaK1AcwKomVUQoomOwiiiiz4iKKKK/AQkBCSPFW7dUnCFJlUhLcdU1KdunCEclhwjdUfm+1UrPzfaonGC7c3jJAvnBYR3WXjf5Rd7FiHdZz2leI/aidNEPaRqItZeYog8RqglSVFFre4EoZVHdVMKSxHZCpnlRC0UUQF0EqKLHMKSEAMq0osLlSI7IZSkohO6KUtwklKFqKgS1TNKkWqzAK5S3JQYDKEmCUDXqyZKihchUTKpQJQqQpIQndRKRY5UlKzqZ1JZkqSEDTKtKSKQoXAc0KF6rIt2jQRut3gd66qx1N/zdpWlGyba1Oquabg6B84JA6sahXBS84e1rmHQhTMRupokZ0CrOPFCXyEMpSlGZh4qZx4pcqSlL8jQ4HmpKVmhTOlBshVnHil55UlKDM48VMw8UuVJSkmZh4qZh4paiUTPYbnAgoJUUKmmdPsL0Sf5GUz4uf8Aa1fRDe6F87+iV/Iuj/af9oX0QNl9X0/9UPB2zeyWi4p/JVb2fvXnHxM1vrHipP8A2h/2r0c4p/JdX+z+9ecHE2vEeK/3h/2rzPUPxh3dJ3hr9GgQpnQeCi8ifL04HnUzoFRUFtXxE/8ABM9qxsHveprEHYp2Pa0mT4rUMcWOzDSERMuxDg/tDmrBhYeG3Da1EAbwsmdPOUQPOpnQDdFARNLzqZ1UBSAhS86mdARBUAlEDLpVKspUylBaiiiELG6a0JKJrjO6Js6FEDXEkao0SikKIZ196iwxqtU1WpLQbo0CJuqIsTVHkU2ueeSuIWtxe6yU+rBglCZau5rGvXc4+Oiz8C3qLVB0kCdittgg1qIq3TdkSFo0VwiOQxsgI1JVoSSeavGNnIQMlGdglNRgytIikclqKKK0dkTNmB6NpkJQATWd0J2VWoooghGiTd/xcpx2Sbr+LlUmLHNN7pQoiN1QZqs+LTkgEomCCpkjZE1uuqrPY5IorLRCqFMRZyEBotxgG1VaVbnh/aqtMYpWZtuRsrU5BRXVRRRREVKKKQpCmiltRIWogJKUlANUUKiICqUoFCig2UShFTlakSpoCN0Sow0ExMLV/fuJaWdoGJUjawiAyDTdy0/37P5ituPltQE05AUxUzRM0yL/AIjwvC760sLu7pULy6Duqpv3dlE6LZPlj3ZtTzPJfJXTz0hCx6dOHK73dXaWBa0t/tgD96+nqfEdC7ayo0Fwexr8w2IK3y1cYtnGyJmm0czMNAD5FfjHT308WXRbZ1bW0Hy3Hq7Yp27XAmn5v8l0vSz0s23Rzwjd4i+PlFSaVvTJ+dG689uIsYvuIccvMSxCu6rdXryXFxksaStNOuJ/lJlLHx3HcQ4rxm4xPErirdXdUyX1TssWANAZHipG3kiAELr5fplETZb25hCzcMrdXVDfHRYpEFXTdkrMcNIKWT4dQ+hnaWxyXPEdXUqN810lB+ek14O/NaHFqXU3by0wDrCT3ZuowKhktC/81srnjVbUubu4OxdounwSo13DN1VntNp7rkHubStsh7zzup5NZixWcS6s/TXRS9vWspuDNSVh3lwWUxRp6RzS7Wg64qRJJjVOTKcaOsaBA60jvLMZQzOTRRhrGNEALLp0MgmFdWmO6m1ohPp08tIBCaYqXHksptMBoEaIUxHUpcFr8QoTVnwErdGlqYHJYOIsy1aU/O0KIJtX9ZSHkruKeZqTh7SHVaZ5Gfcs9zOzspsdL0W0fv30k4LSqPJqMqyx0aAeEr7ybSa1pAY0Na0BxOgb5r5x6BuHcGsejhvE965jLunjDKBqkdynkeSD7wEzpf8ASMq3T62BcKsBkFla9J0A8lxdRh8ybhrpzjCKlh+kx0r0bq5PC2GVBVt2kG/rtPZcz82V2Po08LPwHo/FzXZkurt0v8xyXyq7C7viG7p4fTca15iFbq2vJ3cdCvtXouN9bcMW2G4pbC0xK0AbWoD5k934wfgqbcOOmoacuWVu6wgZbweYXSMWgwsD5cJGkLfggLzsYqKdt3AkJ3Ua4FQ7qyJmlEaJZ3RuQOCK8lKKKKTkiiiig5KduqUdOYJTswdElFZNSnbqAmdyiiURagNEDu8Pajcws5ylnWPaolFudxf+PuWF85ZuL/x5ywvnLKcf22iVqKnHQoM58SqpLURlohLgoLUVZSqcHBChHRWX9lL1O6F5KA86AmSoNlEEzQpnQu3VICL5CFQ7IZRNiQl0FA9xB3UBlC0c/VVnKpwkqoCFjDzKF71UBQgFCxZ/JCamqkBAYlCxdYrFWEo+SiFicZMqs6rkq0RAs6mdA5UNkDM6mdLURNmZ1M6WoomCzM6okBp8SgUSILdDgl6KlIUidQtk5zTqOWi5Swrm3umvns7ELpQBAc0yCpLMLpVIRuiQpFFWYKwZRCKKKIsiih2QygJRQbKILBhTOhduqRFjzqFyBUVKH2T6JP8AI2j/AGn/APKvodvdC+dfRHcTwVQPPM/7Wr6Kb3Qvqun/AKoeBt/slouKfyVWPg39683+KDl4hxU/+If9q9IOKfyTW/s/vXm7xU7/AKQ4qP8AxL/tXm+oRPGHZ0c9mtzFTMhG5Vrx5equVZ2QzCsOzKES1OPmKLPatKXS2NFtuIQRSb7VpgYCIbPBrvqKmQ6gnmuhJnUbFccx+Qh45Lp8PuOvtGun3IMkO1RZ0t2hhSD4otZ0hCXoJKog+KBmYEq5y6hJ1BTBsisjDzKvOECuW+BRFrVaqSiB02QtQlWDChUAlEmNGoKNA3kjU1K1ooG6qSrCtxRygUQoqLphSVFK3C0Q0QA6o59iii4Q1IpudyC5q/uPldyXHQA6Qtpitz8loET3uQXPsDiAfFQXB7QAQZ3K2+BEOfVG3/6rSiTHktvgEh9TzH70RMxTeiAN1chK18VcHxU1LMeZUooBK2xihYKJhMq2tjdXEKwiiiigW1xKYHkCEpqIGTCBrTKtCwRKJBDsk3X8XKcdAUm70t3eSkc2d1A8gwhzyTorjVUoMzEqZkIKtRxFkyqUV5UqhMq3HD+9QeK1QErbYC2HVD4K0DcqKDVQCVai0UV5VMqUWpRRRWLWN0WyFoJRwhaiZUV5VMqFrGyiiiForUAlSNUAVtGEeS5Yk53afOXV1WyCVy7iBUdp84oFw7xVQRz8Sm6HkqInlzUY/kie74r9KHNT6UbjOSA5tN4jcZQCIXQ9DXpFX+AuscMx53yvDj2W14Odgjnyha30vLU0uka1rNEZqMjzIb/7L8awy5Nv2STleAHD/wCcl69csYcf45S/TvSK6Shx7xhRt7WoamE2tOGQey4k7nzX5RTPaLsxcfE+C3r7anVaYAAOy1FzR+TEgAmfBaVER2Tjl7lohslh2sJg0Cx/bRTt0uoSG6Jjt0DxIVoJdPhNXrbFgO4Wpxuk6le53aMcsvhmp1wezbL4rKxy1+VWTngd1WZ1JWDYgKXC99SkknQT7VoatYVWjXaE6zr5KFWnGjuSxIykyDAVaaQuDVeIkk6Qt9ZYf8jphpE1XCfcsjhjA+uZ8seyGnRoK29SzFqSHiXkyPYojyjJr6Vs5jTI1OyuqMjddFmiXbpFej12gWzKGLQokOLiNVktZpssgU2t7MaqxS0nRCSAzVa3GWxTY7mDC25hpAKwMcoj5G5xMwQdERTAt6Ia8OB3Gq2FG26wdvst8QmYdh4dbsdzACzK1E06cclFlNjQ45vrPg254Wo0qRw64ri4qv1zucAQOcc1zYbkpBjdGeA5pjNKhHJC4HYbBMoRiU+9rYVXo4ja1DTq2DuvYJ0EL74vry3PEmD3AOevjNkK1V/M5G6favgLFaZrYdWpMbLnjKPfovtvgjEaHEXC3BeNtBdloVaE85AAj61z7u+ERDbHtPd+gYdpfNHOFvFosMOe+HiNFviIXlOqZCBCLMqUU0i0JlUQoTCouSk2GdVaqNVaUIoqzKZkoQmChIkyrJkqbqBRGiFGWkhCRCIkGXzKrJJHtRoZg+9JRTm8XH8OesKNZWdjAi+esFUmOzS+yESEOTzV5tVayVuSpkKDRVsqzI0uBc0LlRJOyqDzhTUomUOyAtlGQqgpUpiQQqkyjnyVOSk3Ci0HmgVh8Aqp1UFwh2QojshRJdQ9pVMInsLjKHKghMqlDoqkoi1qKpKklC4Vmd4BLcCTKbp4IXOG0IXBQJCvMoR4KjIQuFkyEOVSSpJQuFnVQaKsysaolJhUXAKngygI8UBdaJgIsyTkhwKPMgvOfJWHEhAiGyCy+D7lv8GrmpaamdVzzgIJK3mDACz03lCG1BCvOlAmFJRYSNpgIBsiGyK0suPgoHHwUEc1DHJFkJlRRRErlTMqUREoSha6XQVHOjRADBlFTYHirLUsO1CYXKR9h+iT2eCqXk5/2hfRTe6F86+iSZ4Kp/2n/aF9FN7oX1XT/wBUPB3f2TLR8Vfkmt/Z/eF5t8VfyjxX+8v+1eknFX5Jrf2f3hebfFX8o8V/vL/tXF1/4Q6el8NbOpUlSdSqcV4T0oyWSIUaQN0EqEhQtE21XEZBpsHMlaYrbcQHSitSd0SoHUrY4Te5KnVuOUHuzzK1ygf1bmu5g6IOwBkgc0axrC6bcWzfzxusiZQXKioHzRA6boryCQZ2RjZSVJRPlPBWqlSUVyECFaCUQOiIx8rRMidUMqSpjy0Fm7Y8JTc48UpolwTcnsWqFZ2+Kkk7bKwGKxHLZGQC4hFTcS5WW5lbW5SgtxgFDm0nWEThIKwsQuPk1sSpiLgarEbj5VX3loWOCEG6sbrGYoGNFtcCcA92vJao8ltMAE1T7EjyN2CD8UaFjYZ/5kS1EVtVIhsrCPOuijDrqryyplhAakKxsrlADQQja0zMaKJjO6EEarUVjdSKd3SkXjh1FXXksh2rSFjXTP4LW9isOZG5TEobpwbImVQRqtSIUQWN0Q1QgSU1rEqxTTC2+BamqBz2WpyLbYAIquUxFIltwCBsraNVHOh8JgECVZAYUhFKiCsoUyhWoggbGyuIVQTspBG6CK4UG6JAMKQiUQU1XzUU5oKf3D7FylQfhHf2iurd3T7Fyz/x7v7X70WUEt9UtLgByTEDmySqR+Q+XvTIwqq69wXFadImiGup1Kg2BIgA+9fOD2EPfpGwX276RmD0MS6NcQdVaC+iOsZ5Ear4hoOL6LC7vFgJ969rX+MOHP8AOWfY3rmgMfoBsSs65pCtTzBsrTZsuvgs6xvSNHbK61X3YtayyOOTtRvCUxwcDBmN1u6lLJTD2CTzWJcWArNFa373z2rH9pxm5pryhcCYgJhBDjKg1B8lZdncNPyXFVu3iulc1rrctOocuawJsYhH54hdUylNsHeBVhw0Chc1RPZGnvTsKs34pf0bZoJLzMDwlbLAeHhjd3d1nuIpdZsu04R4Wp4Td17mQ+XZac8gicW1bhrMLw5jYGRjYHmVyFzdvr3Ltc5B5cgul41xI0qDLOk78JMmFzNGhkGc946FU/auZ8ktAhE4Ck2eaHMGtJWPVrGq7KNlsygVJ+erPJZIPZhBY0c9UNWxvqLLak0c0S0t32ajJMBKxZoNmRMkxHxT7kCpUZOy12N3QNWlQbvIUSOisqPV21LTcBOu25aYBEEqsIBrVWMd3WMBR4rUDrprAqjnsp+XPEdkJzaWblqnWlHrsTuGeATnUcj1GWTTHFrqjeru7WBI6wSPFfT3QLeP/wDpFwnTmGMrXE/Fq+ZHMFTFLZpMfhG/avpDoD7fRTw2AdRWr/a1ZzP8ZTl5fvOF/wAdaeWhW/cQVoMLcG3TG/1Qt6vKjzLf9QiiiisgLt1R3Ct26o7hBFFJUlFgFwCsaiQjcGwhEQgrmoN1Z3VKsqyKQgcrUUJgEITuPamO2S3bj2olzuNGb5ywFnYx/HnrBSQJGvvRQopKpxCoQEao5QE6pxEUUUUiKEgKSgegkhU7ZUoe6qyAUO4UlUdws0x5WdkEwjkJbijUSA7ogQhJEoBO6pFKpyM58qUJAUQvKKrzjxQOMkqpVSEFzCEmVHFVKCKKSFJQCBoiGyqVchGynboHInESqkIBlRCT2lchBasHRDIVoLcRlK3mCn+C+9aB/dW+wT+K+9ENjKkqSqlEchgiFRcqlSUOSb81AIO6qVYOqHJclSSrJ0QomMlyVMypRCckmVFFEVnJFJUlQlSpyl9leiRrwTTj85/2hfRbe6PYvnT0Rf5EU/7T/tC+i290exfVdP8A1Q8Xb+TRcVfkmt/Z/eF5t8VfylxX+8P+1ekXFhIwit7P3rzZ4rcRxPieu9w/7Vw9f/XDr6Xw142UQh0BTN7F48O8SkaIcyhOiSNNxE/SitUDIW14gANJhO4K042WP7WxGqIkqpVt1O6lefDZYLdClVLDzW/zQMzVyDXdU7ODBC6eyum1bdpmdNUZMhRRRBYRQgVytY8BoGiipp0VqRFUSrUQW0KEKNUckA2q1TdlasIxNGyUNETSga1WhUkoLJygk8lzuK3XX1jl2C3F/cChRdmPeGi5tpkvJ3JUSLCIbIRsjaRCzyixOa22Afxg+xaoQTotpw/+Of8A2f3q+ONDdN3d7UxABCuVYFn8kQMhAAFY0VwxqjkLSiGpVZBfNKpRRTAMbJjO6EsbJjO6FItTmopzQlEq6/ilb2JpSbr+Lu890Vcs38WEY3UDRtyR5R4KiyxyTQNEpECfFAZ0Eq2vQbogAFaBedbbADLnlaiAtvgGnWqUS3JbJUDYRN2VxKICN0SkBRWEUUVQUFqxuqaNdU1rR4KQMKJmQeCmQeCCwNFIUURWQP3QppaDuhLQOSR5QW7un2Lln/jHf2l1lQANOnJfjXSn0vYZ0Wtovv7atXfXd2eqEtHtV+HLwvGfF3CpzJC/Nej3p64c4+rm3o1zaXg7tGs3KKn9nXVfpPWAkM1ncOBkFZTryxUjPk5npFwX7+cFYpa5c7nUXZQPYvgTEMHuMJbQp12FpyQZ8fBekwpfKGupkACow0yP7QhfHfS7wZ1GKYpZNn5RRcb2k0Ddndyj/en3Lt6fKZimG3+M2/EizJHmrhQlz2yNYMOB3afBRrZ72i7IilOXJtMMrdeIKyKjH2dwKzNaR74WPhtI0nRG623VCHNcMzXbzyRMeWvxfCWVaLb21bmBGrQtFlJDpGXyK7XCc1nVNGp2qD9RK1nEWDOtS64pNmm47BZT5bR4azAT/pakCujuquXBqxPeDjC5vBmH74W75gl0exb2/JNi9u/4SEG34RsTb4SHH8ZVK6xjTb0ABoQJWFglnlp2rYjSVm45WFraVXEf1QVddxuJM+VXz673ZtdNUtplIzuJcNhKMEtiFaGOXkVSA0lYhdJpsbzKu8uAxraIOaq86DwWRhFkbq7M7UxMqJTi32B2DaNsXP0PmsTE3ipUIGwW8uA21tTI1hcjf4iKRc7edFCZY1Woa9fKPm81h06BuMTaSJy6yskE0rV1Q95+qzcAsXXRYQ3vOifBFob6yoCxw6pXdo4jRaM1nVTndoJW54puG0/k1jbGY78LV4k0WdsGEQYlFclcNjPc31XlCbWOZyLhml1WC1rhwh1XQKnANbrqQJVMm2LXU2m5xNgHIL6P9H+mB0b8Ps5ipWP1tXzvhTc1zVqsnNOk7Ac19UdEXDFXh3AsEsas5mtqv8tYP7lzZz2TL9UwgRfMHsXSPC5zCtL9oO8D966M6rjAQhO6bASyNSgpC4IwPFXlBQKhSFZGquAgBzFGiAmO2QIJllVkVmeSgJQVlVwrlUgB/aCWRGUeaY4RMJbtx7UTDnMY/jz1r6mwWdjZIvnLXEkrKfKfCKKKKyeQFMkoy0AIZRCohRRU5VkA5UiOyFTAmfyQkyVcBUd1IpQqjsgzGd1E+AZGiGArlRYBbxqhhGdUJ3QUooogp3dKWm7oHABaYgUJ3RJbj2irC1TlUqIJMKZ1SkBBDsoBorOyEOAWIjgqhU4ydFUoLI0QwrlUgpoTAgiFAUWxEeS3mB/xd/8AaC0TdSFvMGOW3f8A2gpjyvPhs1FQdoqzexashKIZUlASiHNCmaUBKIQdUSCKc1FOarkIpzUVOVI8i4UI0QyoTotR9meiN/Iin/af9oX0W3uj2L5z9ET+Q9P+0/7QvoxuwX0vT/1Q8bb+TQ8VicIr+z9681OKnk8T4n/eH/avSvisxhFf2fvXmnxS0+s+J/3h/wBq4ev/AK4dPTezXB0q1QEK148eHoyg3RHZCrzKUNRxCcrKTfFaWfNbbiMECitMZlUmIT4MGvNRw80LZ1Vkqhcq18VtMDr9XVyOMtPitWdUVN7qdQOBiEqUOz15KwPFYdnc9fSDwdPBZjTmEreoEVgSVSimgwQBurkJcqSlAmuJRpbN0YOqULmCriQhIgogYQEDCmZCDJRZUBKwYQ5lY1QMa6RqrmAUqYWPe3XyekZ5hBrccu+vexmwB5LAYqeTUfnOsnRW3RAYMosqBqYlC2CCtngBiq/+z+9awbrZ4D+NqeQj61MDeDUKK26hTKppW1t1RZULN0xRZagIRN3VK27qS1omtlCiDoUlrVh5AhUO0ohYw8lFqljRNZqEFapNx2rep/VWQ6ADose47NvU/rIOYBMlNGyENElHlUUWrmjDUMQUcwAlLJEK1UyjyqUSFbfAP6VarKtrgGhqqYQ3be6FapvdCtTQiiLKYlCpBZVYGiiYwDKNFpUAQydSiAhWoUqFVAyrVAaosqVBalFeVUlQhYEqFk81bVCYSoA1W9gkcguD4g4awviVpt8SsqV1SJ7lRswu9JzCCDqsP70UTqR2pmVaJpExfl8edMPo3DhuyrcScLVarH2rusfSFQzT1G3MD2LedA3pAff80OH8fqNZfVCBb3LtA+NP3L6fxLh+0xHBr6zqU4ZWpPa8t3dDSvOfpG4Rq8FYu6va5m0WVyGVGyDSfMwPJdeuPmR3cWWXy57PQqthl217g2nBcAcw29oXz56T2HV8AtcL4npW8C3qinc6d+mWkQffC6H0Y/SJbxbY0OGceuKdLFaDQ2lUqO0rCNNfFdb6UuGPxHoZxqoaY6y2ph2WP6wE/Wqa9c47JaZ5c8bfC/G2AHDcSo4pbEHDcRb1jSNmOgafWtNRbm0d3j3fArq+BMRtsWtn8KYo4OsbpvWW1w75j8okLR4ngV5w5jFbDL6mWXFE5qY8Wcj8F6OcRPhy45ce0smwcIhzYKzo2+zxWFaXArOylozeRCyXVm03BhmSufvbov8AbPtqwccjgNNlsXBt7SdScBEaBaE1RTdmGpHgtjRuhTtusgyDqomIbYzLnhhr8MxhkmQXS0Lbsotq5qZJgvafjCz7ujTu2UqxaMw1Dlg27w28c0/nt+qFWmlw7fDZpVKM7BkrVcY3hNo2mD3zJKdc3ot25s27NFz/ABLeipbUCZmCpTM017i6mwO3nxTG1mEB09kala+/uupsA93NoIHNPwag6vRY12vWa+5FO090oMazrr+sAB3WDkut4Sw51PDaNSsDneC95XJ4qW1sRs8LboxxBd4L9HpPFpZU6TBmdUgADkEWiGFjdIMsK1aq7KwaMA5lcTd4e9gZ1ujqnbjwC67En/LcUoWjiTSpDNU8JXO45ftuL59QOEt7Ab4BCYai9umNYxvJ5ytHiV22B2jcJw75RVJGQZiCuQ4cw4Y7jnag21sZk/nbrqeKLo0qQt2/PGwUEdmLg1J2MYnXrfNLpHsWv4wr56xFMdpugHiur4dsm4TgDrioPwtUFvuXL0LR+McTsiHNomXDlCi1Z7+G1qUhZ4bRtxoRGiw7u3qNDREvqNhoC6T71i4qOrVNGgaBFYYO91w2vVbDQ7sZlhyltDL6L+jK84tx/CeHaVF1SvitbqHvG9Jp3cvr3iephGF9INbhXD9LjAaFOncH85z2nX/0r8+9Ee2tsJ6TMT4rxSu2hhOCYd8rc5/da4GSD9i4Xor6SbzpC6aeLMYvQ0VMQeckHZtMmPiCq1cSplMxL6Cw2BiDRzIXQ5VzmEx8vpk6khdIuOI8tJ8QotgIUx2yWppW1O3VK3bqkoDk13UyolEpYLoS0TwfFCEpW1gwoTKgEqEQqpUoooiS3uMpeYZgDsmPaZQZJBnfkokaLFMPrXFyXtGhWD96rie6uryy0AoerAKrSXLjCbgnuovvPc+AXTFo5bqsp8lak05g4Tcn5oQHCbkHuhdNr5Ki0k7qqtua+9Nz+aELsKufzQumLSOaBx5HVC3NHCriO6EP3puvzQul05DVUZCmILc3967jwCF2F3A+aF0kDwUc0QpktzBwy4/NCH71XBOjQulyhSIVfKXNHCrkfNCr713P5oXSF26GT5KeMJc596rn80KvvRc+AXSSfJST5Jxgc2MHufzQhOFXI+aF04JQkE7qvGBzJw24aCcqw680zBGq7AgbLj7zMbmqCeaVAEkBKdqVZBKpTS0KjzUhWqJhRPheoUQQqkqy7RDmWfdFQmclDCgUVqhmg9qhIGxVHdVuq0JmV5kBKqSqzEhmZCHaqsyHWZTGPdJwOWCtzgzs9s/+0tCXaLeYG0i2cSdytIiCZlsgUSEbolelLXmCmYIMp8lMjj4KpY+8rAhUxpburJhC1q8yDMpmRaB5kJqQUMoSCTyVZiw0PBUc4JbZCjpKiIBZghc8jZVlPkrAga6q4+zfRDdPBFHzc/8A5V9HN7oXzj6If8iaH9p//Kvo5vdC+n0f1Q8bb+TQ8Wfkev7P3rzV4pIHFGJ/3h/2r0p4r/JFf2H7V5q8V/ypxX+8P+1cHXxWEQ36ae7WyJUkIQovIqnpikKSEKh2SkNRxG4HqYK0uYHbVbbH96a0bXQYUTAyAYVzJQNdIUc6FWgxVISw+SiUjbYHfinV6kjsroQ4HZcQ2oadZjmaQdV19pWFxRZUGzgrjJUUGyiCKKKKaBNMFENTKWmM7oSgRMlRRW3dBWoV5irUlTQiIHRColAifBaLGbw1azaY2Bkra3lbqLdzwdlzVSt8oeXqAYqAGJ0RBwKQmN3UBoMJgIKUjbyUwDG4WzwExVqeY0+K1o39y2GB/jj7P3qaJb8abq5Cj+8UKlUTN0xLZumKKFSiah+cEY2UiKKKIDZopMlQbKm95TQLkU1hhqXzRjZKQImQkXYPyc6Jw3QXX8XclItzA3KYljcpihZR3RtgoUTN0TYsoVqSoppFotrgIJNVapbfh/eqrRCLblujQopyCivxRZo1CvL5Km8kacS0ABUiELESsWiiisbqaQgGqJSVJU0iUQHdHKAnVRMIsdPUFE5soaexRqvcsAbqjgeSoiQhyOTum0a4DsnY6H37r5F6TOG6WOO40whzB1jLk3FF0atAY3b619buEOYfF0L5+6SrH71dLNFgpudb39kXVHjZrszhr8AvQ6aYjs87q4qbh8QYbfXOF3dOtRqut7u3eQ2uww5pDjHuX1h0cekrYca8G3vB/GhDLupbFtK7cYbUIIgFfNnSJw3U4X47xWze0iiX9Yxx+cDrIWgqMNZjWuaMv50wfct9kxjkaryxim0urQ4diFa2bVIures+pTe3uhs6a+wL9kwuxw/pt4KYHVBbcRWLcguDu6PHyX4TSqOpwzMTTHvI9pXTcI8SXPCWL0r+3DnUHfxlg2AVoyiVd2E4/wAmFidhd4NfV7G6tzZ3VM+cuQVqr6sObJLPHdfuvEVlhfSJgTbhxY26e3NQvWCNfzSvwutb1qN1UtLmmaFag4ty+PmrZ4REWjVu5xUgdXqsp5hz38k+liVT5M9jju1KawCpkdz3CXUp9UXUzu4aLCY7OyJ7Oj4cvvl2HFh1cwrBu6xo1arhvnkLBwC++92K5D+KqjKB5rKumFtxcsdz1Cp3Llv8Sug/h2lcHvZQFzmL3ouqVm0HYEEfBbKvXz8J9WdwQudoA1q9Jp2kJ3JmZNxh3WfJbcHWGghdTgds2gzrD3aTST5aLlajxWx+oDtSELorqu6xwKo4d6pp7kaYz2cqMRqVOJXXETldA+K/TMLxfM+rdPg0qDJ8l+XYTRNa7NR2266itdC2w8WrXHPUPb8wppM5U21pfuGF3eIP0qXBgTyXLX1WoXClTGapV0nwWwNw91sKR0YNmqWNDq6nyqq2Xnssb5qaOVug4ZsvvfQZQaQC0ZqtTzS7QOxzH5cC6nTOh5EKYrWOF4bToAxd3B7XlK22E0WcO2E1RNZ41J81EwT3M4kxNlrbm3aQGUxMIeBsOy2JxFwipdEwD4eK5iuKmN4wyyDzBfmqHwau/uMTtcDtKeYBtC3ApNHiVlM0vhDPfTY1zZHYd3WprKb6busANQUgXBg8Vg4Zb3V635VVEOqHsN8AtjdV6tqxlvTeDVqTUDvzMoEg/ELBtMU2XFPFPqN0CXtgyt/pHiuo55yHtMoPHcPvXGejY5zOk6mHOOZ1vUL/AAmNly/GuKVsTxLJVq9Y5gDGD5rG8oC23RPiFXhvim5vmZTXt8PuH06h2Lgwn9y2x7xTnz8vtnBQRetfuHHT2QF06/GvR441uuPuHDiN61rbhlQMLxs4QCv2Vcc49045coQ7IEaE7qOKwTuqRKnJxFKKKKOKbA7VAjQndVQgMKEyqUUUm0UUUUUWF2soYKuVaiYLBEKnIjuhclJiQyoSAoherUtYFFFJVKUtR2QES5GdkHzkpKFoCU/dNJ0Sn7qUhVnuqlZ7qAFRUU5hRQAtM7Kk1KdupWVKkqDZREWiinNRRSQu01XHXRBu6vtK7J/cd7FxVx/HKvtKiQKE7okJ3UJiaVMKiZUduqG4RPJHAgIE2r3UqUOSKpVoTuopNQhIlVIVHdUpVQ7qKSpKiUJCkwhzqplREEiJEFb7BDNpp4rnz3T7Fv8AAf4kfarUrbYzCvO3xVESIQ9S3xKBqsHRUFFUFIVEyqUQRRRRC1SFMw8UKEd4omzVFQ2VyhaKplWhb3gpot9neiH/ACJof2n/APKvo5vdC+cfRD/kTQ/tP/5V9HN7oX02n+qHjbfyaLij8m1v7J+1eZ/FX8pMX/vT/tXpfxR+TKv9k/avM7ix8cT4uI/+5f8AauHrv5YRLo6aO7Xs5okpr5GmivOQvKmHpmKHZL6wlQuMbqKQ1HEfcorRLdcREmnR1WlUTAJqtAiG6ihaY1LVyRzSkWYtrgV9lqOou0HJaobK6dTqHh4707+Skt2wfGm8K8/ksSzrivRa4GVkxKFizTyUVQVcK0FibuiG5SxorkjmklnwohBKkpRYjshU3V5CpLWNlA0F0lSEu6qihbOcTqhbU41eQ7qm6tO61pMADkhq1eve4nXVRp5KKLE3vBMS294Jiii1t3TUsBTMZ3UxCbMG62OD/wAZ9y1zd1sMF1rn2KSXQ/OVqvnK1NKiZumJbN0ROqUixtVoWbFErcZLWN0UIFclWiKLEqb3lAdU3IPBTMFiZsUUIWiESjii0hKun5Lcph2WPfj+DFOMoc8H6FW0y0FAwAtKJukBV4ytYlbd1cBSFaO3YtY3RQhU18Uq1J7ihbbh9mtVakBbnh7+lVoxpHhuWs7IV5YRs7oREAq1JstveCYqDQOStKLRRRSJ8VPEtFETWog3yU0WXEq8iYGjwVwURJWRTInwpASEApNgFHCtoChEK1CoURtaCFeQeCUMd7F+P+kRhN0bLAMVs4bUtrpra1TwpazK/ZS0rlek/ho8S8BYxYNeWPqUXOa4bgiFbVfzHLvxnPC3x90/8E1MZwy14jsGl1xSYA9rRJLRz+C/AWw57yx0tBgD7V9mcNVqGKcO0aVUdbRDPk1YO5lgyGfgvm3pS6Orjo+4heW0ycJuSXUqoHZYTrC9jdpjPHlDy+l38MuOThSHT5J1G5dbgtHNMq0C5mZvdPLn7fYsWXNeMw25rz/wmnsRHzIuXa9HnHp4cuvvVf1CcJrmA76F3JbLpOwv704tb3mQVLO6bmZXp6h3tK/OOpzuIdqzcDzXXcM8atFk/AOIGG4wqsPwNXd1I/5Lp5XFOadMYTeLVuoG4YJIkDNogJ+UW+Y99hhZl5h7sDq9WKgrWbvxVanr2eQWI+adSB+LOvtVGkXDGbTNQtqfOYZC2NWsKzzU5lsLBpviq4fN5BHUIpub4KOy7N67/Rden4Fa7OabBWb3mjRZLjNB4Hzt/NYbpbbgKagOwlhdcvrnv1NCtrj9cUrelSbrAkrX4WYc0nlzUxaqXPdpmkQqzCVYLRAtqlU8ysofhauZ3dCTauy0KVvTH4Rxkwsm4LWF1EHstEucEiETZhAAkmStrg9JrKb8QvTltKA7NM7ud4rSMrNY7M49kbeau8v6t+1lN56ugO60JSPDZWF0cVxc31yYYO00Hw5J+K4u85qjnaEwxq0rLhtIFrXQxo1JWTgtucYuxc1nZLWjv5qJXh0vClnSwrDauJ3cNc/UFyxMH+VdIXEPWPaWYbbO7BOzoXNcT8RVcWu2YbbuLbRjokc12GD43T4bw2jZWgENGZ7/ABKwydOL9LeaOHUC5720hTETO65q+uxUtrjEHuyWrJDJ+c7xWjtbnEePb2jZW7+ptaf4S5ru7oA5BHxNdNxu6pYXh0jD7bsl3J0bn4ysLbT3c5h1o/F8RNar3icxctXjGN1cMuMWoUHloewtzDmI2XZstRYWdd9Fo6mjTzVH/uWq4B4DuOPcfqWjG5+xVq1HEaZWCZPt2V9c93Nn2fVHouYY3DOj/DS0GKwDyT4wF+4vXAdF+GU8F4dwuypNAYxgeAOQiP3Fd4+oqZzc9kYxxhEJ3RKoCpS9hUVuaZ0VQQlFoBqo9WN1T0osEISNUaqAsqSDLKoiEyIUIB3UBSis7qlMRYXlREQ1EqfspiAtU5WpEqZjsAQvRuHZMbpZBKotYUJ3RKoCrSqvmlAd0Z0VQlLBS37o3JTiUotFFBsolFhcJKGIIRndVulFolO3TIS3bqFrUNlEQAylCiE5qKKQibDV/FO9i426/jdT2rsao/Bu9i4q6cflFUzzVZLC56DOpIO6qAoLXMqnKjoVSFodkKI7IULRC/ZEhfsiAtUchURNoopspmCSlIUQ5/NTP5qIglb2yCfJbvAXxZn2rR5xlIK3eCCbIkfnKUU2gfJCNY4BBCZmPihQutKnWlEAluOpUUUMVCp1iWdVAlFGdYp1iAxCGQlFHKQlZ/NWKsBKKMULsqAVJVOdISIKGailN/aSgRKLRuoV6Kfafog/yHof2n/a1fRrO4F84+h9rwPQ/tP+1q+j290L6PT/AFw8bb+TRcUiMLqn+qV5mcVO/wCk+L6D+MP+1emfFJ/0XW/sleZXFX8psW/vD/tXB1n9cOvpmtDtFeZCNlF5j0BZvIKi7RUodkQ1HEP4uitPHmtvxEYp0VpQ6RKiQceamyCSrzKqBZlMyHMrU0g4OVgSZ8oSZKax3ZCgpuMBu+qd8nJmTIJXQg5SuKpvNCqyqORjRddbVvlFFrweSDIzzoqcSNkGsxKYNN1aBFFFFIY10jVWXAJYRBs7oDaR70eZA0AIkEgkmOS0mNXZLhRBGo1W2r1+opPJ8N1ylw91a5fUmZQCwnYiEwBLaTAB3CYNkBN7wTEsGCmAyguVbRJVZVbTBRMGtELPwbS5jyWADIWfg4m7jyUwTLofnK1I198K8qvUq2gkIhqijyUDdVFIoTW5VahMFQGVpEdkIiDZQowYU0CFMbymASoBpupMJQICFQMqwZCoNhKFnVIvm/wYp6Vea27kotzLdJCICEA3KYlFrzKwZQE6omhTxBK8qobolMRQsN0W44fJBqrUjZbnh0ZutU0iW6pzl1RKm7IgJSlUV5VA3VFlSgvXyTGDshX1asNhWEHsVxPkrbooTHJBQEFFmQ5lMyiUrUUVgSkC2qESra1WQpQINgKKZtNlU+SIuEQVKbazHMcJa4ZXA7QUfJFlDm5T3SIMbqImYyuFMsrinzNcYQ/hTjrHMEcOrouqmvRZzcHukx7JRY3g9pxJhVxg2KNbWp1QQxzvm+BBXddPfDVy8YfxZh9B1e/wpw6xlMaupnskn2Bfndy1mM4QH21Qk1aYLHDcHkF9D02UbMamXzXVapw2Tni+YOO+CcQ6O8bdb3zXOtX6ULiN2+B5LS1rVtz2G9kkS3xK/daHHeG46+54N46ptpVGOy2948CCDtBOvJfm3HPRVifAld99aO++mCPOdl1bnNkauXZhES9DTvnjUuDq0alE5XD3pbhq6O8RE76Lb0K9O8pgNGcncHdvtWNcWWSSwaeK5v8Ap6OP8u5Ftf1bS2+TZi6huGOMwnUrkVBBcVhPaWHtAFXT1doouUzEQ2TaIJEEwpcs62nvt4IKbyGjwTGvD2FvMqyAUa7nUyAAfFBU1YRyAlAybe7ynuFZdVgDDHgrBVpVIt/OUF/UIoho1Lj70i2rAuybQU2pUpuuWFx0YcwQbK1YMMtRXqa1qjcrQeXmsfrhQptc+X6yfP2rBvr99xcB4PZGzVdGuQZ7x8EtLODeteHv0aNmjZHVqBzgdICB1VtNsEgk8gkVQ4vYxpkv2A5KJKNs7Opi96KNOS0HU+S2XEGIsw6iMNsgAHaVHDdGbmngdgSz+MO3jcLQNdUrVMzWmpUedyqtYqktqbbWXkFzgJkrfcOYDe8XVGBjjb2TT+EuTpCycF4UYGi6v6uUDXq/Fbm8xnrB8js6fyazAgsboHe2FjlDTFvDc0Le1bg+Egi3Z+Ort7z/AHoKNNtNzLCzaDXrmJbyHitcyqLGhRFNrm1u62m3d3tW1uL6nwXhzrmoAcWumEU6e+UfuXN5bMLiqtTY23wCzqZ6jKg+VVGnQk6QfJfRvoz9Hf3g6GOK+OrqmQb0ttbIPGrWkEO+MhfOvRJ0b4n0wdIFjw7YhxNy8VLy5aeyxjtHEu5RK+8fSE4mw7hDo2wro44PZSrNZcW4uK9IdhsOEiRzVpvGHNsmJns0PCNPqqOHMPK3Hv1XVvaFoMAodRWtqXNlICfOSukdRJ5hRK36LyDxU6vzREwoDIUUgt4ynRDBKaWyoGwlBBkFQ6pjmoC2EoA7RUNQiIlCBCmoXtCYQl5Ct26FypOJajqqUUSi1ZlRMqKi6FBaiIVKZsyhMKJ8ASVJ8gqmSrjzCzoJVEwrVO2QDmlRU1WlSsW5AWTzTS0oCYU1KJAorLYVJUoQiUJEIlRCiYlNBOgQESiJ5KR5hUpZQEAhCiQndKFIS8hElnUpQqo8ljh5LibtxFzVHmu0fo0rirv+NVfaomAtXMKhsoooWTKEmFCYVEylCF2iHMrOyFKF5kLnSpmQqBRdCgdKCqYcIQBxCmijHP0KXmVElRKT4FllCjGyE7om1RoV0OBGLE/2lz+4K3+CGLI/2lBbY5lMyipTQYKnsQl0lBqrSi15lCZVKKYLQ6qsqtRJFZUYgN80GZUASZnRRQPfyVOHmoZVaygmVWdlFNzCsi32t6Hv8h6H9p/2tX0e3uhfOHoe/wAh6H9p/wBrV9Ht7oX0en+uHj7fyaHij8l1v7J+1eZfFX8p8W/vD/tXpnxT+S6v9k/avMziv+VWK/3h/wBq4Os/rh1dL4awbKKgdSrzQvLd64VHZTPKkoNNxHoyitCJW+4l2oLRSolEiZzRIWlXKhCxuiQg6opVhEbHAc0EqhuVRZkB419i3GAXZDTQLp5haOUy2rut6zXt96Ky7dug13RSFj2twLmg16bKtAOZUVNKsnVXiLFjdMBgJQ3TOQVuIIHVXmHiloaj+polzk4jV49fBjBRa7tHcLTgQAJlVc1/ldwXkq26tCzFjdMGyWN0wHRBaYzdLlMYdUDEPNFKHmgczZbDBv46PYtc06LYYMf4c32KY8ol0QOp9qKQgHed7Va3VXJRNJUGytu6txhXkJW3dQ7qN3UreRDdXIQqIGZijaZCWNkxndCC5hWHaqpUREjSrsH5O4JrdkN1+KqexFXKjcpiWNymSgogkoxso3ZE3dWhdQGqOFBuiQRoJGi3fDgM1lp6XdK3XDverIiW4Gytu6pW3dFRgIlBsogIbKSFBshO6AplU5RqtBQGqKGqioiJmhgNKkKm7oxCKzkoaK51U0VORXla5CtAN0aChsqJKsbK0UJuKTbikaVRuem4Oa9p2cCIgr8J444Iu+Bb92JYdSdc4VVeTUosE9UeR9kEr97Oyx69NlWlUa9rXAiO2JGuh+qVvp3fLyZbNUbIfDfTf0fs4nweljuGsFSvRaZDe8QvyrgrpRx3g4m26xl/aNMVLS81AX1px/w7U4C4kfbvIGAYh26FR21Fx3YfbovnvpM6L6jcSr31lb9TeHtuojZ7fFejfP8Ak8zDHhlwlsBwZwt0sYdVv+Grk4NjXedYvPZJX51j2C4rwrcutsbtDQe3TrWD8G7zCwMKv77hrHG39i91rfW7hmbPZqN56L6T4b4jwnpV4eAurelcOYMtelHaBVuOOXbHytnOzTNz4fL1cUqhzUzISWjK6eXiv3Pir0bWVOtueHbs0Ae11LzMH81fkuOcG4zgF0aeIWD6LG6SB3j4rny1THd2aupx2xU+WDR1aDyTnUQztNMnwWA2r8lcS4ua3k0rLo4gxw2WbqXXYajWuA7fgmOMUNTrCx7m6pAauh/ILAqXVTmdCrBRJFZ5Hio4uc6ZUGuvirVZA6jYwfFPp1APJ3ilFSUWhk06sS5xzPP1LY4cQztAdZV5HwWop7hbzCw1tMuI1RJzbJ9xVz1pMrZWlJli2WMBcNQSscXTAIOhQVaxeOwUTHllXOIOec1VxceTW8lLe5LaoaGmo87MG618uBkd7lK2Njj+H8MUjcOaLq/OzDrCzyaOnt6lLhi2GJYjFW6PZpWx3BXNUquI8V8QU6FJhusQun/gaA1yxzPgNV0nAvRFxh0vXLsVoU/k2FUXF11iV0QynRbGzWu0n2LNo4XacIcUVrLha566sD1dfF6wMg/msDtROuyrjrhXLY/VLbH3+jxwueFuCqDcX6RcYGfEb+lq21DjrSYeRC/VLLBKmFDh3B6l0cUuKNF9fEburq9tRwBaCfaDyWr6E+j20w+zqXNwx7rq4YLq4uLntPp2061STqNZ3XScMGtdsv8AE7qgKF5ePAcPzgzQOHlqs9sV2ZxNzbpsFP8ApLLMxGq6Ry5rBSflgEajcroXvWUeGy3NlBEJg2QndSAUVu3VIAdv70L9UTkKAYQEapsoTugWWk8kMa6p3Ipb91WQJAjRBMI0tyCoQP1Ca7ZKO6VYpoVO2RKinFJcxKHMVbkKjisip2yHOrmWyqcQLVcwgLoKEvKnwjkYSISn6lTMrlCJtHahDCKVEWgCh2Vu3VHZRPhYp3NDr5o3bqpWYqQqO6pRBEB0Mo0NTYIFVCIK4q7/AI1V9q7N+y4y7/jVX2qshY2UUGyh7qgCTJUVKSgh2QFwHNE49kpL0BKi4DmrB0S3HtFUFVDLtPBArcdVUq6yFRQqSiJVmKkqlFEoEHATqt9gjg6zMGdVzrufsW+wD+Jn2qIIbYEQohB1RSrLKBCtBKmZFRzCkoAZVjdBZcFYIKW7kiYiYRWDohlSUSOQqkSEMqcwhIwRKppGZUqZ3kVfbPoemeBqB5Zn/a1fR7e6F83+h3/IOh/af/yr6QGy+i0/1w8fb+TRcUj/AEXW/sn9y8x+LP5U4r/eH/avTnin8l1v7J/cvMbiz+VGLf3h/wBq4es/rhvp8tYNyrQAqwYXlU9ESo7KZgeSh2VoioGm4k/F0VoxstzxG45KeuxWm2WYiJm6FQGCpDSNEKHMfFEdlZYQ2RjZKB0TG90IqnzgjjsoYVjzQbnBcUbQYWVDAW0++9r+euTESEchB1P33tfz1Yxe2nvrlm6pgAhTA6n77WhOr0YxW0A0euUiVbdCrDqxi1sT31g4xitKvTyMcStIDqjGhkboAO6e3uhKiUQJ8VQMVt3UAlXEK0Y2ImM2QDdFsp4yGjZRCwyiUVQOnsVscG/jzFr6fdPtWfgv8eHsVoi5RPh0p3PtUjyVnaecqlrxZDGyIbKACFasIo0aquaICRorQIRoiaEOUo2NKCNYnBsthEGgclUEHSUFCiOZRCmGnxUBJ3UKE9jGoK/8XrexG0ILoRSqeEIpyckGalNazVE0CfejiEXUKavq1YOqa0BALGJkKKIJC3PD+1T2rTLb8PTNadpREzTdN2VwqY12VEG66opysQGikBWoiFgCFMkqxsqkoIGwrgK267q4CAQBKOFRCqCgvKrAhENlIREqaiUaAigIqEDVFCkBRBIUhUdwjylXAwplzaRpz+1Fl8VMokeSDnuNuC7Hj7h+thGIMZV60GrTqx2qbxsQvnU4VVsLm64W4kAr3VAn5LcnR1enMNfPiRB96+q3eIAJX5/0udFzekDCOttqvyXHbPt2V00Qc0aB3kuvTs4/xly9Rr543D5V4z6DK1+11xhF1TqVm65bjRxX5WKPEnRfjJv/AJNWsK1PR72gmlWHuX03hV/Vu7erZ3tM2l7RGSow95p8fq+tfn3G95xTwZbPrXVtR4lwVxkdnt0/q2XqTrxjHlDx9e2b+Xk2fAfSVY8a2tN+H120sVj8JY1tA88y0FdVWrYfxG19rfA2d6N6ThlPtC+XsZx+jilYXeH4d95rwOzdZTqyJ9wELo7Pp0xL5Ky1xmyZiFOm2BdUzle3zJ5qvOI7S1y6Sp54u44o6JLapXJp0mV27lwHb96/Nce6K6lhmqUa1Vg+jqjsBZDunrFrWsWWMXVoNQ2o3KW/bKyP/rd8tp/w6yaHc8uqwyyxder5mL86vsIubE5bgNcfFgWKG5QB4eK7XFuM8LxcZW2BkjQlcZXINQQC0kmGt3XLlk9PGclDVSEI6wu/EVRG8hHoT2TI891nya1fdUKQrgqQUu1ZikY/tBZdK4yuiEmkykTro7wWRSovq1QxgDS7QOcdPaphWZpm0q7nwGDteRgpgrsZXZS1dUOwDSXE+GgX7V0W+j3w/jAsr3iDGrrFKNxDBZYZQzva46CYdIC+2OjL0d+BujLC24ti2G2OAW1Ha4vaorPePHI4CJ05pM1FwRNzT4Z6NPRb6Q+lQ0X4dg1bB8LqD+PXzIa6ebfBfVXD/oY9F/o/cN+tPSTeUcXNo3rH0LwjJUO8NB3X0bgvS9w/c4Pit1hdpXZguHCBXbbaV3xo1jQ7Y+0r8D4i9HXjj0teLLbG+NL+pw1wcHza4U2XFzBsSNInzlcUb4jL+TTi+bulj0kLrpavG8PcOYfWwbhdhi1wWwZD7gTADgIb4c12nAno/XnA2AUOJ+kKjTNWt+SeH6DJqXLzBaKrHQDl7Pnqvt/ot9GHgHoloMpYJgtJ9yDmN1dkPfPiJCHpU4v4K4FqUby5s2YzxMwFlpbB4c2m784tMxy+C0jfGSmWt+B49w9iPCnC9C0x6tTqcYcTNDsSogmLSyfobcA7ZTpHkgpUhSpCmNqYAB5QqurzEcdxm8xjGH9bid08vfzFOdco8kw9lhCrM3NoiKimZhZz3zPJdFAXO4KP4aF0sBQkDgggIngoRsgpwEqoCt26pBRAGqW5yNxS3gIBUUURqikKHYqDZAB3CB41TSBCEtBQKUI7KNwAQIFndUjcBKFwgFAJEhKcxNG6siUGJ1auIbCdkHgge1AgtlURCYBCGpsFWQs7IUaqAgFRRRRKYRQmFR3QnUKqwXPkqIeaJBNEBdBIUk+KVUOpTHE5Cc/VVnSgSd1atOPc5De6Wn2LiLv+NVfauzf3SuMudbqr7VhnFStE2W7ZCpmlRUSF26pW5BKCzshUcTBS8x8UBuS4VZyeaqUWRw1QncK+akIrKP2CFE7ZCgiiirMAokUe97lvcDMWh9q0DnS7TwW9wM/wQ+1QNpn8lM6BRWBqIZUlWBZoUzoFFEg8/kpn8kCigNhSEvMfFTMfFAyFIS8x8VMx8UDVTO8gDjO6JjhmQfa3od/yDof2n/8AKvpNvdC+bPQ7/kHQ/tP/AOVfSbe6F9Hp/rh4+38mj4p/Jdb+yf3LzE4tdHFGKed08fWvTrio/wCi639k/aF5icX6cUYp5Xbz9a4uqi9cN9PlrAjZulzBI81eZcFQ9A0xCE7IM6vP5KaiktHxMcraXmtO18gErb8Ud2itIDosZiA0GVEDXQjBlRUCK5VKKaBjZGw6IBsjaYCUDIhURKmbMolKqDdUeVCjGoV4iEwY1sBFKFplFCTEQlMyNvigyo2+CqCV5lSsCUFomtlCia6FfjAcBComFYMqiJVgQCJCDCICUBsTMqBohMGyIlAcohZ+C/x9vmFgASthgoi/YkRFqy6Y+HgVbW5lR7x9qNjStVBhuimVWolCgyTumspjxQDdMDoQQsgbomhVmzaIgIQECiMAIAYUMumERKF0+CICQgDCExvgiliGiVdOPUu80wmBKTcmaL9NtUVpzrd/ejQN2nzRyjS1jdMYTPJLbzRtOUopOU2Zr5Ka+SHrPJEDKIuU18luOHzIqe1adbjh/wDpfahdt609kK5QtOgRASpSivKpCtTQiIbKgJRhpAVRSgEq8plW1uqKymVXBVgQUU+SFhyqZUUKZVMCmtVkQiawlR7SAFNICryqgJITMh8koLLQTumtAgKgwwja0gBXpagloPNTIPFEdFU+ScSg5AeasskEEy12jh4opk7K8qRExNoy8U/H+ljgQ2t2OLMOohtSkCb6mNQ+nzMeK/PPvnRw+4Z8rdSfg96yWVKkGmCd2HwOo+K+pHUWV6VSjUY2pSqNyuY/UEcpXzN0m9Hlpw5iFxgV22q3AMYc59C4A7NCvz15fN2Xp6tv6yeN1GiZrLHy/OukD0erDFnuvcErfIazmy2i1s0idz9a/C8f6POIuH6lRt1hjq7Gb1qHdhfoJ6R+K+hnHH4JjtKre4cxw6uvWcdWeW8rtsF6XOE+MG1WUa9W1qZe22owFoK2z1xl3hTHdswqMu75bqvbMPcGQYyuElvuWXbYZc3FCpc07Z77Vg1qkQPgV+84mzhirinU2OGV+IcQdq0ULfMyfNzZhaHpJwW9wfh+m7G7qjhtw/WjgtuBnLeWYb/UubLVDv0dRznu/LbC2deV6NGm3MT3nDkuzw7Abe07FKg24rH+kqax7IXO8L2zhibWOdke4CGjbUL9N4aweua7RRYalSe0W6jdeXu2ThD19dZNlgPRleY1bwHUJOoaWak+C5zpH6JLjh22FepattK0TLRDHeS+i+BuGxcspvuMXo2RbqWPcGfaj6dOHzifR9fdVVbf1qLc9N9MyBGm/vXDjvnLZEW7c8MYxunwxBzEHWNJHipkKbQktyOgFpIMc3eCZDc0c/DdehcxlTz6vyGjZm7uaNrTbN1VcGtaTt5lfplj0c8J8FFt5xpjfX3TYezC8Pqhr6jYnfUFcBguB3uP4nbWeF2ta9uaxytpWgzvnxIGoC+iej30Oa+JYhb0uMOIKGHXNcBwwihUbVuH0vHKSD47SuqJjGLlhnjOXaB4R6YNfge3pYT0acF2PDt5U7IvK1sDdVARAJcyJK/Z+hj0a+kj0hsVZxd0w41fUsIBBp4Y+q4CsJkS2dR/7L966LfRf6O+iKw++VnhNuLmnT6x13ejMWwNNDq0rtb/AKdeEMIw91w7EhifVjJ1eHkVD7IbtsvP39V/twhphhGPeXcYVw7hXD2EWWHYdh9GnZ2YDadINhumzj4HzS+LONsE4Kw+teY7iNGwtGDMRMaeAhfgfEXpA8T8Sk0+HbAYLZkR8reS2qG+MEbr87qcOtvb0YnjN1VxrEc2YVq7spB9mq4o1Zbe8tfmY+z9B419I7G+NGHDuEbMYfhhEVMVuqehH9Q6GV+d4bhDLC5rXjq9TEcQra1Ly6h9Q+wrbEuFAU2hrGjZrdvglCQSSZK7Ywxx8QwnOZQEBoA5ePJA9uhKICJVkSCtYhW2VgzYvB7F0a0GD0yLxu2y6CNYUSmFESlkGSmKolQSUQqhNcyTohLCEQWWeaE055phKFFiMqoyjIhDEom1akKiSAiIhURKFyEuMckGYyjLdEBbB5ImJQ6glLBJTCYagGgQmVEEqnN0REwhc5CJCGRzQkwizISJRcKh2UVOdogW4SUuo3QIy6Shd2kCyIVIy3RDlSgtRXlVKJhKnboSreYKAv8AJVosJ3UzKpkq8qUvcKQuZM6okJfEhRcwrUFBsE6qEQr5qOGitclQB/cPsXFXDv4VV9q7R3aY72LiroxdVfaqZRflMdisqsaKKEwq8YTCnICIROdqhmU4wsoiQgc2EwiAlvcnGAoiFBqiIlCBCzotRMFTMo7dUrVFCE6Icys7IVSrRK8yB26vMqOqiYRCvE+S3+Ba2ZPmufc6J9i3+AGbI+1TEd1myUUUWvGBFFFFWhFFFCYVuMCK4HihLlUpxgEooNlE4wLhSFRbm5wqyZTunGBZ2UZ3lN1bBDk4wPtn0OteA6H9t/2tX0mNAF82ehzrwHQ/tv8AtavpMbBe7p/rh4+38mi4qH+jK39k/avMTjHXijFvK6f9q9POKfydX/sn7V5g8X3AZxRjAzARdP8AtXJ1cVhEN9PlrHOAcVWYHmhNwCe8FRrNPzwFwzERNO+zJCkhK61n0gU61n0gUFtVxR3aK0YOi2/ElTOKK0ypSbGDqmNcEpqJu6cQyQohG6JOKLGNkQ2QjZEDonEsQKuZQSradVWkCRtIhLJ0RNKtCbNYmSEthRSpmLLHKsGCgaVZ3CjiWYiYhJ0CJhTiWuCoBqhzo2mQrFmtKtKzQUxrpU0WtMZslpjTookswbIgdEIOikqO6JkxpCz8GI+XMWuas/B3Bt60l2XRTHlW3UT2vemtICxjWYB3xvzV/Kaf59NaoZQcCqLgEhlwz6QI3VmEfjAgc1wM6opWK2o0nR0prXsA1cisya0iQmZx4rHNVg1zKvlDPzwivKWVIVhwhB1rfpAp1rfpAiLmTmkHmihJZVZ9IE0VWR+Mb70EOuiCuB1VTzCjqrCdHsnyVXFZhtSA8ZkHNt7g9qOZVN7pUZ3QiKE0ojohHeTImEQGExuhVhkBRCkBBW34fcJqjzWpYxbjAQxpqydUT4boDZMaUptVmUQ+EbXtcfxgUosaioFoOtQI81P6QKxaN0KYl9bT+kCIVWR32e9RRZjY5q9Dsl9az86moK7Ae+33KeIZCo6KhcMJ76j6rPpApjFBg1CkJTHj6QJnWM5ukqeMBjNAo6Cl9Yz85W2owHvQp4wCAAKOQh6xrtOsCqB9IFPGAWYIg4Qpnb+cFOtaPnBX7JtcgqAAqutb+eAqNRh+fKdix5YUS+sZ+cp1jPzksPIAOi1vFvDNrxlgFTDrxofSPapyO1Tf+cD4d34LYdafzwhdU0PbyuOxUWiYvy+f8I4Vw2sL7B+knD2V6dnUdSsr/KT11Pk7QLSYx0fdCmF1qbm1K1o9xjq20nHrHchoNF9KvZSrj8MylVI07TQVjfevDusa42lu9wOYfggSSNYGi0+bkp8vGf0+X7+6u6GL2nDnR/wx97Lu8hov7twech0zxoRsUHHPog4naYBfYliGNGvcMZ111dXE1oJEkMgDL9a/cOOuiejxpitHE7XFK+A4syn1Yu7EhpyjUAggjn4LPtbHi9nDdbh29xGjfWT25H3dRzTWcPPLCid1sZ1cZuHxG7oJu+G+jO46Qr6/bSw6nV6uytn9mpX1gR7pK1mFYziWNV6NCycbSxc1vWuGjtRyK+xumPCuDz0eWuD8b0jSwyg4Nsbum4tFJ20kNhp35hfI+K3mD8DY3iGFYZiIxWxpEdVc6S8FoPLwmPcubf8Azh6PTzxfsfRZwrZUrtra9a4rNJialXOfhC/V+OujexdwliNSzvK9rcutnQKr5pnn3QP3r4+w/ptxjAzOF0GGdjUMe9bOv6SnHd5ZVbK4+TG2rNLX5nwYjlqvO19NlGfN6OzZjOL8uwnhnEOIMdusPwq1dfX3W1B1TBPWFveLfiFi3FrVs69ahVo/Jrmi7LUY4EFp8DK/ZPRv6UOHOiDiPE+J8Zw+riOOOGbDKFNhc1tQ5pJjx7KHAOjXiT0guOcX4muKFlQFa5c+9sC5zHU3EaiJ5L1Yxie7y5yrwX0H3nE+J27sI4FwWm3EqzorY1dN1oM5mYAX2Z0dXPA/QLbs+/eIjjDpBuGB76sF2n0dN2obr7Vx/DvRveYXhlKwqX4w+wbTitb2DWtbUHgXEF31rqcH4ZwzAbenRw60bbtYNCZqOI30LpPNRnNxSnIfSLxtxL0w1qdrWFbhzh5j21nUGvHX1Q3UNLgNQYjYLGw7B7DCafVWdnSpN3DmDKY85mStiaMkx3eU7+9RtGCsccYj9FzK3PdVhz3540AOkfBLcweM+Sb1amT2K/jwUS4GEEDmnO2QBsqKKDlBVOaA0oyIQv7pUoZuEuHyxuvJb7Zy53CCBfNJMDxXQvqs+kChMKUQ9az6QKdaz6QJRIphC5wjdUarI/GBLNVk/jAkQhOakKjVbH4wIM4+kCTFFqdqhBhM61v0gQl7Ce+FUsBOqqVb6jAe+EPW0/pAhaFwQuIKF1Vn0gVdbT+kCJ8o4iEEhR9VkfjAl9az6QIUNzgCgLgVTqrPpAhNVkfjAiRZwOamceKUarJ/GBX1rfpAi3ISBx3Qdefzwp1zDu8ShyCTG6khU+qye+0+1B1rPz2j2IchkiEKo1mAfjAg+UM/PCHIUoSNUHyhn0gU+UM/PCJibERO6DIAVHXDPpAh69h+dKilgkAGVeYeKB1ZvjHmq61v0gSkUvMPFA46lCatP6QKdbT+kCioWtI1lW5wAQmrTjWoAlmpTH9JKLL+a72LibzS7qz4ldm+swMMPBMbLjrxs16rvNVkKGyp2hVjZU/ZQmAEyVBuqURZbnCDqkv1ROQygoEKjuqUlV4q2F26qVbjqhcVWfYtCdEOYBXKW5RHYWooNlEnuQCodfcuhwAfwE/2lz7xOvkt/gLw2xMuy6pEd0tmoh61n0gU61n0gWqLFIUlK61n0gU61n50qbLNlC4gIOuZ4qjWZGjvioLGHCd0Wf2JPXN/OCHrGfnImGRnHipmHik9c3wVfKAPnAIHF4HNC5/ml9e127wFfWs+kCIsQfruia+XJfWt/PB8lKdZuZEvuH0N9eAqH9t/2hfSY2C+bPQ0M8BUP7b/ALWr6TGy9rT/AFw8jb+TRcVfk2v7B9q8jOOK728ZY6A94AvKmg9q9c+KvyZW9g+1eQ/HJHrpj/8Afan2rm6vvhEujT5aw3D577/ip8pf+e/4pJcJKqWrzcrmXaeLh5P4x/vRdc/88rHzAahWyqSd0gZGZx3cokwEQJA3UpOarmEprtDqrEk67ITI85RselQETN0Vs7OpnQqg4TBQs1plWgB8EQ3U0WtG1ApJCUWdmQzLihCIDRKLNbumtSGuhNa6QlFmImJYOqIPhQlbUY7yW14TBrqgI8lG7qtSQja1WRZjdlaFG3VWgtWdyYwyBKjWkow0BSiZG3ZQuLYIOU+KHVWBrqiDW1akfjCr62p9IVTQihATC76QpnWPAjrClDQpkaoiZoTar/pCmU6r5/GFKaN0U5SitX3P6150zlXmd+clAgtVQETEMjM78761Osd+eQlNaCiDURl2GHvziKhTMzydXylNBB0ThDgJ3RSxNzgd5XNT88oQI2Rs1Qs2l3VbWyVTNETTDkLH1Wso2CDCjSdVbRqiBFSFR2VtaSiYENkbdAhgomhT5JEHubs4hR1V/wBIVHNg6KsqmpVMZWfp+EKPrH/SFKYDmCbCkTrH/SFGKj4/GFBCIbK3EWajju8lW17p3JRM2KNo1V4AZ3+JCNrn/nlWRorYdVIHM/8AOKMVagHfIQtBKaGiNlADran0hRMe9xgvlFkB5KZPJBfa/OhX2vpCqDddkWXyVakU51SPxhUDnxqSfNWQSia3zhTxlaYpTXuUc94GhhGRl2KBzgBqC5R+6VV1j/zyp1j/AM8oYzbae0qDWYgAb6yp7wkXW1PpCrzuPz0sBwbmiR7AI+tIqXdCiYfVY0/13AKe/sryhmNc789G17gdHStJc8S4RZgmrfUqcb56oWtvOlTg7DhnuMetKTRues2+pKn2OUR3t2LRUdrmjzX5l0o9PmGdH+aytnffDEHiHNaZbR85Wg6Run7B7jh91lwniVLEsTuZp9ZSf2aI/OOntXyDxTj5xq/dSbXLqIeeve46vdzgq0a7/Sk5TPh03Sf0n4tx5Vqm9vX3Vs4y1jX5Wj/yr8+YQ1xOk+QgfBZDLZz6RLdI5LFDT2nKtNsZo0Vc3JR1SI0mdELGGo2BusllEZWEtk5t1PfwtOV+WCax62Wk06rDmY4Tofcvrbojx3h/jXgZuPXeIO4c4kw1wtq91QMUHHcPfTGh96+UcRszRvGvAhpHJba1xC/wXD7uxtqmW0v2/hqWwf7VaJpXj7PvbDeKRRq0rTF61FnXhgtsRYQaNfnuNjp9a6gCGDTLuYlfHfQ/0sYPwzw3dYFxsy5xPArgtbb1GumpZVCYlp/qmD7l9M8K4xRoWtnSt8RGL4LXaGWuKVT2y7818c1SlXVRogJgo3OABJkewJUjfUjxKTCYEdkp6MuCEgKkxS5eRSITYCW5kk6JxVtBsgO6MNIVFsbpxQDUbGD4qs1T6QoyIVSVExRZbnVPpCh6yoPnlMcUsgZZUeC1Gq/6QpfWPJP4QolREbJE90FufUB/GFV11T6QphbKW5sJPdNFvfU+kKDNU/PesiAllonZVpBZqPA/GO96AVHk61CjqCCIQQEF5j9IUDqjvpCqPJA8aqFoB11T6QqnVXx+MKKELxoiQtquO9QqOqOA0qKoQuQQ1qkfjCh65/55VqnEDZAtz6n0hQdZUH9IUySUDgEFGq+PxhQCq8nWoVaFwCAjUdH4wpb6r/pCogciYi062p9IUJrVJ/GFRwgIUWiKDUrVJH4R3uQGrU+kd70wtB3CosAGyifCxDq1Qn8YVXWv+kKJ7RGyCAs6kX1r/pChdVqAfjCqdogJlKkTran0hVOq1I75Kp26FysusVak94qnPzd5CTAlCXB2+qiQTtkKkyhcSJUJhTnZSge6Qhe45t0IPiibEgeicdEsmVNFiQndQHRU46JSlqduhcqknmqVJxktFFFctUcZSpDU2CkqnO01TimAqi9zO67KqzSgLjO6RCZGa1SPxhQ9c/8APKEu0VSVdUfXP/PKnW1PpH+5JzHxVz4oDdVqT+Meq62p9I9DIKFxAQM62p9I9Tran0j0rMFMwU0tBvW1PpHoTVqT+MelZ/NVmEpSJG6q+fxjveq6+o3XrHe5ATKpymlbN+U1Pz3/ABU+U1OsH4R/xSIRMAJk7qKUeiHoMOz9F1p49ZV/5V9RM0Y32L5Z9BP+ay0P/eVf+VfUzO432L2tXbCIedt8tHxV+S658gvITjvTjTHj43tT7V698VfkuuPILyE48P8A0zx0eN7UH1rm6r+uHRp8tG5xDkQ1QRmMqzovPmHaIjzUb2TKGVeZRUos5r5V5klpIRh6UmzWmXJmYBIAOaUZkqKRJ2kKAwlh0IwQeamlRh5KmWXboA4Ao83aSgY7KsOIVTMKKQxplWlh0Is+kwlhg2VzCBr55I08ixqU2kdfclNTGHKZSUmxKvJ5lAKg8EXWjwKqtawyOaaw6AIAJRtEFTUlmtCYBICWNEbXTorUqvKrYZMKKmHK6YUwi2S3QK0GfyKvN5KTyNpA3Vkg7IBLtlerd0Sa1Ega/wAkYM8kVuF8wmc0qddkYfJ2RTKbMChEqg6CiGqKXKNEItUOyYGEhE3I2NTR4JbTBhNA1Q7yh0OisAjVGG7K4GylFKDSU6lTHMoWxIEI9tlNSUJjVeUgyqa6ExrgRslShbeaJu6gHgoTlV4x7AhumsSQ6Y0TWOU8VoFmVgc1UIg3RTEErBkowJQhuqMCAFaoVVlVoshiVYpk+CioAgEpjWaKBsckwCQgFrcqMDSUJMEBNYJCCss6IhTA5q4VoLDIV5VY2RBhIlALdFZcRyRAZd1CAVIpslGqB5AEqzOUFva0nQKJ7Ed/C48EQaBEiCdvNazG+J8I4Xsjd4riNvZUQJJqvAPw3X4T0gemjw5gAfS4fpOxiuARnpgZW/FaxjM+FcsqfRdSg7LmLCz2jQ+9ctj/AB9w5w6x33wxe2t3s71POHO+AXwbxv6UvGvGzjT+X1LG3c4xTtnlpA+oL8qvKuKY/dudUdc4hdVHaHVzviFeNUeZZxlfh918T+mJwRgVR7LPNiVZvgxwEr8uxz068TrdfTwnCaVGiJyuc2T9a/D+HugTjfil7Ba4FdNpu3qVGRC/UcB9Bviu9FKpfYhZ2lHd1J+bP9it/wCPHvMp+XnnPaHKYp6UfSDitV9Q4qLakfmig0D7Fw2NdI/FPEVbrbvGbqoN/wAHVcwH3AhfV+G+hJgDAw32KXVZw3AmPtXcYT6LHAWG0ctTC2XjhoH1KYJPtWOXV68ezfHpNk+YfAZx3FLuafy2+cD4V3u/ehbhmKXrmtf8rdTcYc6pmj616OYf0CcB4e4OpcOWwcOYpNW2u+i3hq9sXWdTBrNtB3/ctkLP63XHdeOiyme74gt8NZwVwW0PeyjfXnZD2adlc1bMZVdDarHmZEDmvvit0K8E3NGnRuMGtq1OmIaH026JLegrgGh2qeAWk/1abVz7Otxy8OrHpJw/T4iohjQ8EwSNlhVLZoZoSSd9F93joZ4IzZjgdr+yao3oa4Ons4FbRyii1ZfVR7p+mn2fCdvbtoukk7eCdQyOYQ45dfBfc7+hvhICBgVsPbRaqHQzwg4Q7AbQjzpNU/UxKPppfD1c06wEuEgQJWRTbb16dMVKrAWbdsL7Z/8Aolwc7Q8PWZad/wAE1Yl30D8DuGnDtqHeVFqn6mIXx0TjD5FqYdYv4afQbc0nVC/rOqmSPGF0vRVxzV4QuqWF39y+ngWIHI0VHSLetsKg8OXwX77c9AHBLw4twOlTefnNphcJxX6L+DYi1xtLuvZgCW02aCfA67K+G+Mpq2OenL9Q1eOelljvRtjn3kxW0p4jQoGBc83s5HTyhdpwr6YXBPENxTo3WbDqrt3Oa7Kvn7jL0XuJ2VjWoX9PEabQAwVC41I8NQvynGujTiPhyq4XeF12tbrmbsvRw4ZR5efnjsxm6el+B8c4DxNTY7DMStrpzvmtqAO+C3z2OpkhzcsCSTqvJ/CsexLAbttS0u7iyqN0lhIIK/YuBfSx4u4X6ht3cDFKI0cyqTnI9+n1plpifDPm+/g0SROitrCWiRC/Dejv0teE+LqjKGKVBg9w4w03EZSf/LK/crG+tcUtm3FnXpXVF2ofQeHiPdssZxmPLaMonwtzYGyWW5hrosl4Alp0PIeKU5pGkQqLMdzUOVMImVWQ+SRUpKc1LI7Kc5qGNISYQQoDCNzNUDmkQq8UpmVESpr5Ka+SrUpspwIQJz48Est1SpVKqNkhBkKeR4oC8AxCrMDHc2EJbKc8SDCUdFFLQDKgemwgewoklU5E4FpQkSoRYUD2+aYRCFwJQstCSjjzCW7QoWrKheIVh88lHdpCwFLcjLoQHXki+Mwjm6JaadQlE67ItcKJhUTIVnUbKuSFwBzZCST2oTy5Jc0h0qtJLcSh+bKaQCgc3RKCzqgJRE5dEO5Slgu7pSo801x0IQZVEptMwQOfqVMrvEIDoVWi1O11QHUoyUGxU0WhEKlZdohzK1FqJgKpzBR2yEGEUQiEJMK3FAXILJlRDmUzKJWhReQUDzuo46oXPB5KKJlA6JQPVOJnRCXFKREorzKASJQl0KKWtchCd0vOrD0osRMKt1WbMhcSNkosRBAQ5lUuO50V5VaIVmVKpVnRAQSZlWhFizxspnlB3fNTvHwUyDzI2O1hKynxV0wc26qPRD0Ev5qrM/8AeVf+VfUzO432L5Z9BHXoqsv1tX/lX1MzuN9i9jX+Lzdvlo+Kh/ouseUD7V5BceOHrrjmv/39T7V6/wDFX5Ir+wfavHzjv+W2Of3+p9q5uq/rhvp8tMD+9WD4oR/n9qtcTskSig2URAxsrahB0RjZRIY0yimEtroV5pUAnCWlRjCi+ajagEUiXJmUgwqa9TP2kDgNFIQh0ommSgkK4loAVnZRiVYJgKPMJhRqmWXFTEULbumDZDEIm7pl4BNaSRom5FTOSNVxFtEIxuhGyIHRXBhGwGUrNBTGv0QMOyiDNKOUUyF1pVZyVUqe9ERNHUn6GUbtdkinuU9qLTkJia3RKCvMihisbqhsrG6KGfOCMbIPnBMYgohPbsllMZui0LHeThuk/PTxsrRFpGCr5qmqOMBXjGgTRqmJVJ0lNVxYBKYxpjZCxPZ3QiiAwoW5lTt0bdkFtYmMaFQ2RsQQaogNEDN04bIBG6ZBIEKg2U1ogIKgxsjYDKkomboLyIwzRRENkAmnJlWBGitW0SUEAkhHlCoMgo0FhoKuIUamBsoAEc1ZGX5spjQQ0xl8y7kF+LdMfpO8PdGDK9rauGI4sNBRaZDD4ny/zVsYnKahEzERcv1XH8dw7hexqXuJ3bLOhTGY5nAE+xfLnSt6alCzFTDuD6RfWaC111VgtlfNvSh0v8R9J2K17jEL2t1D9W2jHEUwPIJvRV0EcVdKl/SZhNm8W09q6qU+w1dMa4x/JjMzl+LScWcd8QceYg67xTEqtxUqnVmYhg8gFueBehHi/pDqAYVhTzTAyitWJps+MGV9mdGPogcL8Etp3GPEYviJ7Tm1fxTD5L91tKVvY2rbaztadlbt2ZTYBoubPqsY/F2a+lyn8nyx0d+gtb2raFzxViJrPABfbURDR5TzX77wz0QcG8I2zaOHYLRzM2qVBmK7OjavuSXatb7d0/LStu9qRuvM2dVlL0tXS4wxKNqQ1ot6DLeNJYIV1bBpeDVeSfahveIqNAEMAELmsU4gq13HqzAXmbOpzunoY9NEeG4r1rejOUj/AMy1V5j1O3B7Q9y0jqV3dPyjNqsu34ZqmH3FSGeBXJlsyl04a4jyTW4lq1CG09Cdljivitw7sZiD5Ld0qNjbnLSpCvVGzvBZhrVxT1c2gPICVnOeTXjjHdo6eD4k+HVbkMH5qy7bDW0zNSs97vBpTDcU3PiX3DvDkrBuqjoZSbRb4lU55I/iyaNJoOjS3+0sgtEQ6q0ewrWvpln8YuxHkkOubFj4Dn1SPNOeTP5bcChQ51jPtRG1oO/pHn2LX0MQpNjJZuI81saWMmm2RYkecLTHPJWdcI3DWvHZqVEqphdcHsVSB/WWTTxqdTbuYPEhZDL+hWEuOVb85/ak64aSrh1cDvLBuLCtGrA4eK6x2R6RWptIiQFaNk32Z5a4pxdaxY4ZHtLQeYWovuF6F4x7XUadYOEHrBK7m7w59dpFJ4Do2WguaF3YvPW08zNpC7sN2ddnLlqie0vx3i/oI4cx5v4WyFvVE60hElfiHF3otYjZ03VcIri4OaW0amkD2r7L6ineg5XQeYKwrzCn029lsrt1dVlj+Tky6bF5wY1wjjHDF4WX1lUovB7waco966XgDpm4p6PLsVMLxSq1o3o1DmY7yMr7Vx3h6yxig+3v7RldrhHaYJX4V0gejZZ35fc4E429wJPyd/d9y9HX1eGztLhz6Wdfh+p9Fvph4FxX1FlxBTdh2IO7LqwMUyV+/WGJ2WLWor2Fwy7oOOlRjpXlbxRwhjHCly6liNs+lDtC7QHzC6roy6eeKOjauxlpevr2YcM1pVOZpHl5recIy7w5YmYmpelMgTO0qBwPNfl/RT0/YB0n2tOhTr0rLFQ0Z7R28r9M33LH+xc848W12txkJaeGISzVVCXIYDk57OyltbCBbmgBAmO10VZECnjdAdE1yW/ZABMlKcDmmExU5Zz5C/ahcAdlb90MhQtAVTtQpKkqJJKc0ygcITnpR5qqpZOiFWd1SBXV+aB4jRHnQkyZQLAhSYVuOqFxQA4aqQrcYCDOi0C+aUlXmVEolJhC5wCh3QVNgiY8qJk6eKp4KoGCqc9GgVR2VoXv0gboAczxQEDkjBMGUPMoFOGqpE9CokAgcDJ0RqHZQEkEnZA4J3MpZ3QLI0QzCbEoHsVgDiIQqOUGyqKdslndMdslndBFUhQ7IUFO3S0xyD5qACZKmnNVKFxhBbiRKS6TsjLpCpAEFRHKAnVBRMFQEkqHdUDBQEZhVJUL9EGZTApziVQdAVoTupBZpVZkKiSDL/NUx3aQq6ffKqPRX0EP5qbL9bV/5V9TM7jfYvln0D/5p7P9ZV/5V9TM7jfYvY1/i83Z5aTij8l1PYvH3jv+W2Of3+p9q9g+KvyXU9i8fOOv5aY4f/H1PtWO5rp8tKNvj9qtC3uol57uENlEIKJEIm09kpG0kBAbOaNo1QM5o27oCUVtEkI8g8EFjZENkKsHVDkJQbogAQrDRKHkZRMCBGxAaIbIVbUBDdNaEuIKY1AY3RIRuiQW1Ed0tr0RfqgIbotGpbXSjGpRnPleaeSNiXCYxFJNA0VDcqpVhCD6Y0KJBS2KYBJRYTEUIRoibqgMbKxuowSjDRKKCG6PkEMQUR2CtAMaCUbHoPmomNC0xFhnaT2iCqACIeKsC5hEdghbq8I41QRveCYhA1TWtBQRiezuhKYAmBAQ3TGjRBzCNuyC0bFA0EeasNIQW1GqAEJjGgjVBTGyU5rNFbWgbBEgHIjYxE3VENEBMCsjVAwFODQRrugANkpjWKw0BW1BWSFKffRqgA3UDVP8JuoG2ml3+IWmD2Na7vrllpa0gS6o9wHwWn4w43wngPBKuKYvcilb02k5AYe93IBef/Th6SePdKWIVre0ebHBQ4tp2zT2nt8StcdV95Y8/Z+n9PHpg1cR+VYFwkalvbjNSrXtM9qpry9y+X8OwrFuL8Xba2tGtf31y/RrWlzjPifBdd0OdCfEXS9xJRw7C7KoWZwat0Qerpt5uJ5r0k6JvR24S6D8GZVFBl7jBb27qo2ZO8t8FOzbjqjstp0ZbJuXzj0LehM20taeMceNaNA+nYHX4r6kscNssJsGWWF21OwtabAxoAjQLdXDamJO+VXDi2jPZlK+RvuxMdXQbsfFeJv6qcnt6unxxa5rHOOWkDUPisunainBrwXjcDkspzmUmFtADKN3rQ4ljQol3VkPPMlefluduOtsbnFaVrTMuBAGy5m/xt9YuyGG+C11a5rXlxLZfPzQsyjgpEVblwbTPzBvK4cs7m3ZhhTApU693U7NMvJOkrZUMLp2jesungf1G6lZ1Kk4ty0KfyekN6rt1HG3tjNMG6r8+ayym20xRdIvcIs7UMZ9I7RBXoUWn+E1jcVPzG6ws4Wt3dtzVstvS5gGFi1rqyw4lluDcVuZiRKYoBTZWrDLSpChT/OKRVZaUHHr6hr1ByGoTvkt7iRBe8sYeQ0WZQwGjRHaMu81dE9mqF1XuOza0Oqb+eRsr+9Ve61r3BldBStcohjQfBObh1Spu4NRXk0drw/QOuTO7zWzt8BJiKLWDxW3t7GmzU6lZtGi2ps6IV8cWWWTWM4fDR2qoHkjZgtEO1dK3HU0m95wMeKF1xa0/nCfILXiy5NaMGoA7/Uqq4JRc3ZbD5ZbHnPuV/LKEc/gnE5NBXwGowfgnOd7ViPt7q10qUC9viuguajLlsUqxY7zWAX3lkYLm16f1pVImba9rGvExl8lHUA4RlzeK2Y+TXY7QNKp4JVSzNKSztDxW0TSkudv+HLS7l7qeVw5hae4wy+s9KDxc0uVNy7N0OaR3StddWxcdD8Ftjkq4e4+TXZNO5pm2q/N00lc7jOHPs25nEVATpBXeYlZsqsyPpgjxduuOx/Bqwp/waqXtbrkfyWuOTJwPEuB2XEFB9vfW7KlN2mokhfO3Sb0H1cFfUvcJAfbD+jbuF9JXXWW9Rz6zHz4kaLXYxQbieHVMpBIExzK9HVv4OTbpjN8VWN/f4HiVK4oVattdUXSHNkOBHgvrHoL9LMClRwfi+s1wAy0sQfsfJy/PeKuj204lpvFFjba8bMOiJK/GMe4cvuGbypQu6RiYD40K9TDZht7y8jZpnXPZ6r4df2+JWlK5ta9O6oVRIfSdIWVkXwJ0C+kfiXRxVo4fiTnXuCucGhmbt0vOV918LcU4Zxng9HE8Iuqdxa1Gy4zJYfAhZbMe6MJnxLNqMSSxZbmnmDI3PI+xII7WqzuuzVjFkFU9ZLmCNkiqIhAh/NCe6iOqhAyoEHdBU2Ca4CUFRughApA9MylC8BAs91LGyY5Aq5AXbqiFbt1R2WchT+aBG7dVAVQiFThom5B4JbxBRck7JZ3TYkFLeIKATshRJbkFITuiQO5oIhqbBCXGd0L3E80EOyFTVA4kInkIBLcBmKsP80DiZJnRELKXzKvOEBdvCNI8Id1Sppl2qh3RIVEQAS3mCUFP3QOVFxO5VIITAQ50R21Q9lAEITujlqA7oBdsg5lG7dCAFWQs7qkTgBKFBEDuaInVU7mhdEqnCUXIqp1Q5WDLCD5yY56DsyrAEJ3RKQFUCoigKiIVoFKoUOyGUEQndEhO6ClY3VKICI0VU++VJVDQoPRb0D/AOaez/WVf+VfUzO432L5X9A4/wDVPZfrKv8Ayr6oZ3G+xetr/F5uzy0vFX5Lq+xePnHZjjXGx/4+p9q9g+KvyXV9i8d+PjHG2OHwvqh+tc+6Wmjy1DXbjzRpDH5SZ8ZTQ+RsuF3iG6JAHaosyIWrBMwqUGhREnNBCIEgoGulEDJRWJ7ja7tBNzpI1KsyOaLjDpRAid0lkq88OIRFQyc3grDnToAlMcjDjOiKTNGAvJ2CYHBu6RmcOavNO6JiWTIUDoKQKkogTG6InL2PD5M6IxVI8Fjtkow0+KK3LIFQxOivrXeASWyEWZC5NAIUgqNdIRQhcrpyEwaJbR2gEwokQ1RjsoW6o8qKyNolGGwhp6hGNVMC2kt2TGEk6qqYBBTA3XRTRaImKsqJjUosxiYG80tm6cNkqULDZKh0hQGFO8tIjsGNEwEbRqgYe0AmgQVYGjGyAGUY0CC2jWUxupQNEymMEFBeWExhKEbprGhBbRCNrZVZUTdIQFl1CY1uiHmEbRKAm7gJiACCmDVBITqbOyENJs6lOG2iASS0wETBm30VRJTWCAgkQiaCVAJKY0AII0QjGoQgSiGhhBNZRtao1kpvV9nl7U8pmYiCTIOglcx0g9IOF9HXD9fFMUuGUmMH4NhOtQ+AWVx1xfh/AfD1xi2KVm0LdjSWZjBefALzo6a+mbE+lriSvVqvdRsaLy22tmO7IHI+C2167m5c+UzPgHTV0zYv0sY9Wq1676VhSM0bYEhrWrq/Rt9GfGemLFm1q1N9pgdODWungdv+q0lZPoy+jBiXTFizL3EOstOHaTg6pUcD+GAOwXpbw7wvhfBGA0MMwy2p2tjbsDG02CAY5nzUb9+OEVDq09Pll3kjgjgzAeiXhi3w7C7OnaUKVPIS0fhHO8Secq3tq4m7r65LLZvaFMc05ufE7jPW1os0APzlnMtBdPaXDJRbuF89s2TM95e3r08MWup27r/tOHV2jdgVg392a7TSo9igzQnxWdi9111X5PT/AAds3dwXEcQY6YdbUHZQ3SRzXnbM5deGET5FjGNtaDQoODI3jmtFbWdbE6hLGljDu9yycPwsXJFe5lo5DmV0Vlhr7poa0dTR5tO65/LsqIa+0tGUQKVq3PX5v8FlvoUrN+as41a5HuWU+5p2bvk9nTmrsXFMtcOZRYatye2O0S5RUIumKLS4xRp605KI5baJNa9ssGpnqmB9YeGpTLq/r4k80rRpFIaF42WTZYBSs6fXVy0vOvb2VZg5e7TstcQxp+d7nUaPNq21rg9vZMBgOPiVltrurVCyi0lo58kwWuYy/Q+ASpRM+xLaZgho0TGW7fnBMaMoICkOncK0XamUzSCk1gMKwFUFEQQPFa1DC5G12UbfFF1jjoAB7EAB2jVNp0nEwWxHitEeRU2tcO3qmgUR3abZ8Vh3V5QtPxtRrT4LAPEdIH8FRfWPkNFNyiob2Kcd0SqDGH5oWlGM1qgltm9EMYI/G2zmqYkqG2dZ0HmSwD2Jb7CkT2DlPgsa2xy2uTAeWu8CCtgztMzMcSSrXEkwwamFF+veI5pOts7KXZh4JlycQpOJojrB4LEfjzqTct3ZvaRu4CVNwhd0xlRpc0ahae5qVWHssn2rd0bmxxBpNG4Yx3g7QrXYja1abS4S5n5zdVpjMIppnX1tUblu2Frzs9aLHcKqNt3VmfhaR1D2cvatniLQRkdDm8p3WFSuquGgwTUoHvUnbFaKVDi7i/t2UhTvGB9M6B8bLk+IOH6lI/KrF4dQOpLTIjwX6XjWF2V7QdVosDQ/vUzsPYuKrWFfCBU+TNNW0I7dE7+5aYyyyiH5Tf2jqF0argXNeYMclgYzw9Z8SYebe8ph5+a6NQv0HFMEZc0HXVm4PpvEVGc2LkHB1Go9ruy4bLeNnDvDCdcZw+cuM+B7rheu57Wvfbk6O5rp+hPpvxbomx9lShWNXC6pHyi1fJa4eIHiv1TE8Pt7+2dSuKYqU3CDI1X4fxzwFW4crm7tg51k498fMPgV6+ndGyKl5m3Tlj3h6T8E8e4V0h4DbYpg9UVaNVoc6nMup+IK3DjJkGQdiF5qdDfTRivRRjrLmhWfUtXO/DW4do4eXLZehvBXG+F8f4BbYrhlxTq06oHWNadabvAq+3X+4Y4T+pbw7JFRpKyNyRzHJA8BYRceV2G4EISTl2WQ9iW5sNVgkDMddEDtDCaN0D2EmUCydNkp6aQlvagW5qDLojOqo6BPIURKoiAUSp2yzmAncoSYRbFCRKtjjAWXkJRdmTHtKWRCnjCbAdELmyiJkqiYCzmO6xSW5MnWEtyceyJUlucJIKYgdTB1Wfe0WAgE6JZTssbJL+yVIpA9FmQvRAMqp/dARwluBzFE2WWwl6p7xMQkkQi0TKgS0yqzSVZVAQUaQKUt7t0ZMJDzmJhEqlSYQzl31Qufm0QGTISnaIgdULzJQDqhLj5IgUDjCM7lCfFCH6qi7N5IMpBmQhcjcZQoXOgIeuHglJiRuS3OKIvBSnPGyUm4lGmQUDzCJp7JQv3SkdiyCq1RHZCiLlFDoFZEIS4bJTRReQhLyVDuqQWTKpQ6KsyCsyqSSooNyiJTVVqo52Uoc4kaIzmZEZCknMAqL55Ks0VApRcvRb0Df5p7L9bV/wCVfVLO432L5W9A3+aez/W1f+VfVLO432L1df4uLLvLS8Vfkup7F478fNJ40x7T/wC9qfavYjin8mVPYvHbjyp/03x0eF/U+1Ybobau0tGAcxKY0wgzZfr+1Ex0lcDpnKRgiUUhATAVZ0Ryk4OEbqwUAOiIHRCcpkxh0KMOEpOaFGv1RFnueANCqa7NulF+itj0TykxpI8lYPaKthzKRDiEOUm0ymA6oKZ0KJEWKVaEbokQtqZKW1GO8iBtMFNaZCTzCaxSCVgE8lUpjNlNAmbJgcNpS2Ig2SlA26uBTCCShaIKaNkpNowahMQA6olFA6eg1RDZCNkQOimIQbTcADKa0yVjt3TqatQYibohB1RK3EEzdOGySzdNB0VhaJokoZR0u8fYgJoIcNE4aoETN0BNTJUDPNW1mqmAdMaFGN1GiFamgQafBNboULeSNKBqxuqCsbpQPmExhhANkdMS5KBo2qwzRExiiUTIqQOUpoBhDS2KYNlBa2NlNDQAhZsUSFiDVcK27K0SjAUwUzvCqMqOm+YCtQvQJOJ4taYHhNziN7UbStLdpc9zjA9iyTT73aFMlsZzyXxF6XnTxUxvEjwngl0773UTF1UpmC9w+b8dfcrY492efaH5v6RHTbiPSxxTcUKNR1LBbV2SjbA6OPith6M3o3X3TJxDRr3jX2/D9u6atbLHWeIC5foN6JsS6W+NbbD6Nu99s0h9zXb82n/mvVfo+4Jw/gXhy2wywoNo0KVINcWNALjGqjqN3y4rFpp0zn3lk8NcL4Zwhg1rhuF24tbCgI6umIJ9qO4quv6/VNkUmHXzWbe1MlNtNuhcYR29iKIYw/jDuV85nlOeXKZe/jE44RA6Ns0hgYIaNFj4rcGm35PT0B3IWwvarbG0LR3jzXDcTYw3CrN7nvJqu0C5Nmy5dOGNtVxXxA23pfJKDx1nMhc5Y2hc81KzC9ztQEFjQN4/5VcEuDnaSuvwvD6ZDarh+EHdauXL+TqxjivD8NloNXXLrl8E26ualU/J7U5idM7eSya9Oq4CkwRO5CXUDMFpZKfbrv5lE8gU6dHBm5nxUrkST5pFG0ucYrZ6+ZlKZDRzWbhuC1Lmt196TG4Hksm5vg6obe1aJ2lI7omQvdb4Wzq6TWuedmN3lKo2Ve8qZ65PVn+jWVbYb1MPqHNVGuqyn1xTb2nBqvMUxnIunRp02OaIY0bLHOskbeac+k+uc7+xHIJb3A9kKKIyY8ESeSJog6oy1tGmajzpyCq3Y6q3MR2TspiCcrgQYTsEXUNoDPUqBvtRAAEA6oXUWVHQ8EhWZsWrieQZbag5zvzisOozFb8w6q2izy3W3DA3aPglV3vGjWyfEKbGFRwOjRINZ5ru3MlZYNGiIbSYGeW6EWtXLLyGE7ByW+1EHPUEeRS1qM+WgaNaAELrsu+Y0+0LHADCQDIV5m+CWihO6tzsxphrvFoVi6dQeXAlwQOqthYdxUrEnqmZgotFN1RxJtUQ1xDk01A6c4a6fJcyL25omTQgc0+ni1Jw7RLXKbKZV7h1pUdmNIMdyLDC1dalXt2O+S1z7KmoWXWvg9vZMha6pc9lytGUwU0dfGWU65pYjbOoPd3azO6sS7pE0w9lX5RSdrnbzW0vsRtetp2165pL9A2oFq6uB18NdUrYc9xDjJtzqHDyXXE2pMU09cFp5geCxc7CSQ2Xcs20+a3vyaji7Iok0L1o7Vs7crmrzPTqupVB1dVu7P3qY8sMrlz2M4ccMrvvrJkMOtehOjvYuKxy1ZeUvl1ASxxgtHIr9DubnqA41NR5riuIbZ9q6rd2g6y3raPpjZnmtv8ADOLcdWOalpqVh3VrSv7d9vcU21aTxBDtgP8ANZNaq1+rdAsZz52XRhlwqmUzfZ+F8dcF1OHLt1ai2bF5/Bxu3yK6PoO6ZMS6LeJrYCvnwqs/JcUCeyWnmPNfpN5YW+K2dW2uW5qVQQTG3mvwPi7hmrw3ijqL2uNvM0nH5wXu6tkZ41Lx9mE45XD1FwLG7XiPB7bErA9ZaXADw4GcvkVnk5iQNY3Xxt6IPTu7hfGBwvjVx1uE3BAo9Zqabj5r7xFjQq02F0Fr2h7XDmCsNkTHgxyvy5dzQUD2jKt9WwWi78WSz2rDr4HUpguac3mqLW0jhBhA4g6c1k3VpXpulzdljAnmIVqSUQZQuaTyTTuqlRIxSCOSF2ya/ZKdsgWhfsiQu2VZiwo7qphWe8gdupjsBdqUpyclVN0CkLkQ2KE7omyi0zshcCnJblIWo7uqKLLKEAS3jxTXHVLq7BUCzCW9Ggegg2S3d4pgOiW49ooBIS3AzsmzohPNTSbJVZh4ouaB3eUUtGUwU98ndVPio7vIXOhxQ5Sp5CXPaTWNfUcA1mZNdhd07VlIklDlLHOgSHVNd1sm4FdO1c0t81G8OV3O76HKWszqnOBatx6t1/zwhdw1W/PCmlbaVztdFGOkwtnU4Zud2nMAkPwS5oicuYqk2Wwah0S0+ra16Z7VMhY9TrGclMA5gJbjJKpz9EGdSDLoQSSVA6VTjChNLOyFCX6Ic6JW6pPNKLtUcoCdUOUra6VchLLoKo1EW5SYXjaVUhJL9VedDkbIVZhJ1S86Ev1RWZG8glDzCHrELn5hoitmqb1AQkdpRhdmUoej/oGa9E9n+tq/8q+qWdxvsXyr6BX80tn+sq/8q+qmdxvsXra/xcmXlouKfyXU9i8d+PBHG2Pn/wAbU+1exXFQ/wBF1PYvHTj5x9eOIBOny2p9qw3NdctEXy4q2v1QEdsq4AAXnt5NDpICOEgaEJzdSiDBsiGyFAC7NvogcrbuhmVaAkTNilg6owYQMajSgUTXeKAnbJtHupZgo6W8ckDUTN0KsGEDFY3VDZWN0DAibuqGykwQpBjdOZslGIEbomkrSIsNYjG6SCQmNMgJxDxyRO2SmkzumDUJxFjZGxCEQ0VogNGyoblVTJI1VhTAa3dNZsks3KaNlIMbprEpmsJo0UAmbpiWzdNA0QUN02mJQACU+kIPuQGGwEbArGytgCA27o0IEJrAC0TupgU1EN1IA2RUxLtfBWFs7wT4QBoBGia0AoBYxGBBUAIRNGuqIsWWQnUmwEAHhsmsB0lCxN7wTmDVAGjdGzdRMHkcKBslRqZsAoopbWJrWwqBACsunYpRS1EQEqQEosKNjssSM1Pw81G5ZWDj+PWvC2D3mK3dRlK1tqZe4u8RKmO80TNPx70qum1nR1wZVw3D6wdjF+3KGtOtJh0zL4KwPDMQ4y4it7G2pPvb66qgANE53E94+yStz0rdId90mcYXuK3juw55FJjdm0wf37+9fVvoUdCdPCMMPG2LUGivVaadnSeNRqCHj2hbZ5RpxuVcMZ2Z9n0H6P8A0N2nRXwtZ4fSptqX1QCpe3Ea9YRo33L9kJbTZ1Y5LW4TR+TWrrmppUd2o8k6i91Vxdrrsvntmyc5l7WEcIqFW9B1Sr1jxr5ra06AawvfpCq1o5m6iUOL3It7VzSYdC5Mu0OrGZntLnsbxEPqAl0U6a/JsZuauP424z+BY5dLxfjHye0dTB1qGNPFajh/BnvbJ59pzjz8lwZ35ejhHGLls8Kw4VajZbFKlqPNdRa2bqrctLRLsbQPYGNEBq6Kytm29DrIDYHxURFs88r8NDdO+91IhwzPdo0eCVhWFve43F5rVJ7PkFsm2xu7o16gzt5NPJZN7SqU7YNa3Kag0PgFbhKrU3letcV/kdrq0aZws+1wxlpRgDtbn2rJw3Czb0Q1gmoTJW5t8HNZ+Zxim0S4lbY65q2eWX6aV1lUZS61x08FjmmHraYhUZdVhRpdinT5j5yq1w0135e6zm/wWk4KRk1hpPqNk6f1vFUy3ABqluXLy8Vu22BuD1TWD5PT1zFY13krVQxjfwTBCjgnlfhqHWPWVBWcdDsPBEaQmNll1GTDGiXLHv6bqFPI3V5+d4LOYpFtfXuBRqZKf4SpzjkmtAcwFw7SltYC1GcHNVfu7mjeXTA3VFomwVDDcxin5LEddVahLaFOTzc7RZ7rZrKfW1XZncmlYz35hAEDlCLUw6lLMZq1y5/h4JZawd2KcbuPMeCdcuZSbLxJWsqsfdkySKfIJay7jEqVORTaSRuVg1cXdP4sp4oNpaABA+m2e6FnkvDFOMAd4kIqGMMqvLWEzzRutKL96YKlK3o0ZyMDT5KvdajhfEadYYPJC6pSqDWmD5rErN1JWMaxzRJhT4TxZtWyY7WnUynwWHWLrXvmWom1CAdd1j4kx9a1OV0FaRNqz2a3iLDKWP4dVoOc1tVozUnTqCuN4M41urPEn4FjLnGvS7NGo75wW5vuuuHdZQf1V/R1DZ7NQLm8bFLid1O4Y0W2M2YnaCV3YubJ3uIYYMUpiqx3ya7Z3ao5+S56/v2XlX5Nijfk2JMH4OrycPatjwpjrcaw5vWHLcUhlqMPJwU4twYYzhz4YBWYMzXjcFTE/wAqUmOzkLq3Lm1aFx2HuECo3Zy403FTD7y4t646yke6Ct9Z41Us3C0xBpLWnK2q7ktfxZY56jbum7PTI7zVu55cDxDZNsL9zaf4qpqCtcNQtnxDWNanTJ5HRakP5Basf2a05TA3Oi1fFnDNPinCqlI6XFMZqR8HR/lKznF7QC0wQs20cX93vH7V0685xUz1xnFPmatb3WC4kaLi6jXpP7w0M+K9GPRG6ZmdIfBowi+rl2M4aOrArHV9MeHuXx30wcGZ7ZmM2jAX92q1vlzXP9DXSfddGPG2G4zSqv6plQCvTB0ezm0r2omNmHZ5GzGcMqerz0moZbCxsCxq24lwO1xazf1ltc0g6nHMxKcTOoXHMUvEWSaYLSHCQVgXOE0qgJbo4rZPJ8UojUqYW8OZu8Lr2pJHa8IWAaZY6Xd5dm5rT3hotffYPSuRLIa7xCiRzjmJTmaLJvKNW0dle33pAMjeVAQ5iWWwVkvSXDdABGixz3k8bpZAlAt26U7ZOIlKfoUC2qn7BEwSShf3iEAJR3TBugcgWgc+ET9CgcJCJLc/VUHSqe0SqAhKKUdwheo4lCTKUgCE7onaShOyUIqOyAug6zCyKFrWu3QxkN/OVeIxXGJ/crZZ1rnWkwu9q6C0wVlItdUAc7wKzxRbS7rcvsUxA0FDhokh1WpIWYzB7ajHYzEc1tgTEJT2eSmhj02U6YhrA0I8w8lTmaqsvilC3GWkJeRGRAVSlAH7IFbyVQ2VOIigCo7oSSOacRHBusiR4LFrWNCudaQWQ5xAJSutKtEUNXc8O0qs5NCtNe4Fc2klrczfJdfJUj3qJi0w/Purewk5SI3kITrqu5u7Chct7bO1yIWhvuHKjWl1IiByCpxlNtAd1SOow03lr2lhHNKEZtHZlWixDZA7midolzKhUIdChMqOAlCdEWtaiGVJQsSE7qs/mqJ0kIiUduqmFQMq4lEJnVZ/woVOAgoW6uUj0g9Aj+aez/WVf+VfVrO432L5S9Aj+aSyPPrKv/Kvq1ncb7F6uv8AFyZeWj4qdlwupPhyXjlx6SePOIBEA3lQ6+1exvFhIwmuBvE6+1eVHGljQqcXY099JpJunzp5rHdC+t+W/OJzCfBWCTpHvXYVcAtKpJDIKwa/CwOrKkeS4eMulz4HkU1qzq3D9zRaS0ZwPBYVWm+3/Gscz2qKlC8yuZCAOBEgyFbROs6IDp7FGBKFqNu6gTKrUV5UBDZUG6yrRAwNkBUxIKbTEOS2O8k2nqfBSDUUOgVE6KA1r5Vh2qUwFMG6BodoqcSVBsrbEydgpgOo0nV4DRLvALLZh1z9EVkcOBr72I21C60CFvj2HGfe64+icibYXG3VFdhl9itrdULck3DrmdKRTRh9yN6RXWgEHSEYJOhU0ORbh9wf6MovvfcfRldg1sBFCUOQbh1w0fiiiGHXEfinLsMvmEQbpuEoce2wuAfxRTRYXJiKRXWBscwjDsuyUOUbh9y0T1RTG2Nwf6Irq21S7RMYlDlBh1wP6MpjbC4j8U5dXnEwrL4MJQ5UYfck6UimssLkb0iulFQymtqE7pSLhzbbK4j8UVPkly3akV1IfLYCJgJ3Sk25gWdwf6IoxZXH0RXSta4cwmMJCmC3NNsK/wBG5E2zuGmRSK6ckzCJgJPJSW5ltpcfRH4J9O0rHemV0bQRv9iNonZEXDnG21c/0ZViyuCdKRXTNpwmM0Slbc22yuB/RFG20rnemV0plWJ5pSXMPDqRAc0hExwlZeMn8OGDfdYTGO8QiYNamnYJTU3eAiROJ0jwR29CtXnKySPBRu4EalbLBCTUqCdgiJmGL8juQPxar5NcfRH4LowCDuiMtEqLVtzDbauYikRLo18F8nem50qts7K24Osq/wCGeDVuw3cMOw+or654x4jt+DuGMUxm7qhlK0ovcC7TM7KYAXlD0k8X3fSDxjfYtcOc991UOU7wyYDV0asYq5ZZZX2b3oE6M7npT4+s8NY2bcPbVrmNmTt7wvUTAcKtrL5HhlrTa20sGtY0NEDQQvwb0OuiocCdHxx25pFuI4kXOmo3tMaOyB9U+9fSGDW/yOzqXLzLX6nxXkdXu5Txh6vTa6xiZbG9rG4qstaejmnM6PBbGhThjRoCFqMIY6pVqXLgS5/ZHsW9s6Iq1yyZgTPJeb3ds+WxtWFo20IlcxxTeA1chIGvJdTfPFtaOfmDQ0b+K/LsWxA3NSs5xO8N81hsmKdWqLlzF7bnHMdDGn8DQOvmV1OHWoZmLBptlWNh2FMtaDcw/C1nZjG49q6/CMOp0qNS4qjL1Y0n53sXLVy6s8q8Ko24t+rpBv4WoJPkFkVK4ruNJmlNg1Kh6ynQ6wCbiucoHg1Z9jheerTtgASdXuC6sdcOXLNeGYf1xdWIik0T5JN2/wCW3XYEUmmBC22MVm2zKVhbgtncpmE4V1g6x7cgZtPNbfLZ/MLssMdSyuEkv2Uxm7+TtFnTAzHvwtrd3YsKTXgS92jI8fFY9vhQcDVrwarzJV4wpScramxwY1ckA6mVuK9pToUmsMMZHaIWUKQY2GaLXX7H4hcfJmOhoGpU8Ucmsc6riZ+S2csojvPG5SMQoUrGm23pEudu4neV1FK3p2NF7KYAaBvzXNOouu759Zw7OaFE4pjIi1tCxrqzh83msCrTkl51nxW5xZ3yZrKLfHWFhihntatQ9xq5ssV7aN2jzBKtrRROd23mshtEPo1ag2bzWHVd1hyE6eKzqGuJdaoXkuIBH1LCfcyS1oBhKubmp8obQo6sO58FmW1m2iyXarFtbW1Q+rUEjshVUdDerECNVkXRDSS0wPNYjaFS4PZBPmFAx6hg6mUiq/K4aaFb2jgwyhzyPYsDFqdGmQ1gkhUlpi1+c80HzifFXUd4IW7KF4KrjXdYVRzfetg8ZtCkvswQSkwljM1VVhDC0Sl1Xmk6OSwsZv61rZPrUG5yzUgblXx7M57tbiNkaolpLatPVsclzmKWZvKgureKWIUh2wNA8ea6s3VPEKLbukdHaEjksO5tG3VEuADKkzmHNdGOVObJwWG446xxU12N6tr3Q9h5nxX6pZXtO8tWvYc4I2K/LMYwo/Lqrx+MJ0aNlssGx24sqTWk6sMOb5LeKnuy7+JBxhhrG3Tw9oLXnY8lyTzXtGOoEl9u7adSF3fE72Ypa07lh1jULki2KoJ1/tLXGfdXOPZw/ElsaNsdNAd1zTKnaC/QOL7P+AOdoc3hyX50GkOXRblru2AGYSpZ1TTr5No1BVUG5okwUus8teNIymSto7x2S2deiy8oVLeoA5jwQQV83cW4C/hvHalpVlrASQ7xBX0dTqdbTa4HQ6L8/wCl7AG4hg4xFjZuKXf01hdnTbJ5cZcPU4drh9FehF0sffbhu54VvKx66zANvmd2i3XN+5fUTQSYdE76Lyk6IOOa/R9xzhOKU39W1lYUqomJYSM0+5ep2CYtRxzCrXEbZwqW9xSbUY5u0Lv24VFw4ccu9Mxwkpbmw6E12jyPBAWy6Vy4+GkgLZCWWQd0/KUtzVMqzLHuLencUi2oJPiubxDDn2hLmAmnyXT1ASdED2NqUyCJB8VFJxlxhOYIHthbLFMP+STUYMzTuAtfo4IvbHILSluJB0CfUb2SgAESdVBZJEJT2zKyHNkSkuGiFkjsoXDWfFMDSULggRsULkZGsoCJQKfuhOyJ+6E7ImCXjWUE6wjedYQgS5EluVInNQkHMBG6Kl1DG8KmTVIa0ST4LIt7F10/K1pPnyXQ4fhNOya0kAv5oMDDuH3O/CVu74LbtpNtzlpgBsJzzI3geSVBB8kEDdZOqCo6CjS6mpUgMyhdoplULfMJQS93aQkyjewzuEB0QUdkKI7IVAS/moNlb2lQN0QA8wUBMo3t1Q5SgoiVWUKzoogAmFTTIlR+6jO6EEc/Lpp70skTyClYGRCXrMKJ8DGvsLoXrTmaGkjdq5jEsFqWDszAXMXYaqqtMVGxAJ81mPz0uJPKFTjGy3+McPmlNS3Et3K0D2kZgdHDkVQBmlU5QBRykUhc4gokt+6gVlUnSEQ2VEKRQMKZlCIU3QQmQqAgqyICHMoHo/6AxzdEVmfCpW+1v+a+r2iGgeS+T/QE06IbMf8Ae1h9bF9YDYL1tf4uTLy0XFn5Lr+bSPrXlfxkQeKsZ/vb/tXqfxX+TavsK8reMf5VY1/e3/aqbV9bWAySoSBvPuQs5+1HGZcjpVIfpJAKlWzoV2w9gd5lXkjVG3b3JVoaO94ZpP7VF2UfmrTXNlUsyWuY4NHOF2qF9IObrleDyI2VZxHDNcDzRNeJ3XQX/DrLnt03dW6O6Fz9za1bJ+R7IH53io4gwQiBBWMH9lGx6cQ6Qja7RKTGnshOIY2pHJM62RCRKJu6rVBufzRSCNElMadFMRYa0Ig4Zt0nOia4E+aniMjMBCjj2TCWAQdUwd0pGNDb8Lk/L9fBdkCCuO4Z/jx9i65iuDVjdUiaiowQSialt7yYDorrGZhl31VZihUQMDyUxpMDdKYns7oQVr5q2zzVqIDp6FZDHBY7U1iAwdQjJBJhLGyJu6KiAMpzQUDd01myKyNgTGIRsiYiYGDKsboWbpiJXMlNpmEkbpreSIk1EzdCNkTN0VOBVgaoWpkqwMaqbKU9ijAlSs0OMfx0exYzNCs3GmRet9iw1WVoE1MG6QxpT2mGiVCTWHtN9q2mAx1tWfD961LO8FtcD/G1PZ+9THdlPlu3M0Rsylok77Knd1ZFMMpt613cp6lW4j5B9PzpKOD8O2XCNs/JUvD11bKdRkI0PxXyh0AdHtTpJ6SsMw4Me61a8VKsawJ0n4Fbj0nOPX9InSjil+2v11rSf1NJvIQYd+5fR/oAdGYwzAsV4tu6BZUuHGhQqO/qwdP95abMuGuUaseWT6jq0aNpbWeH2tMUqDKbGBo5QAD9YK2d5UPyZlqNM8N9yxKFIVsRL40ZofMrMogXGItcdWs1XzGU3lMvfxioptaDhZ2gdEZGwtpgksoGo4dp+pnkFqLsdY6jaDvOfmPsXRUclOlI0axuqpM1DXGLaTizECKLbVroK5epZ0m02uq6NYM2bxK2GKVjc3hceS1d1W+U12WzdiuHLK5dWP8AFncO2b8Ruy94nrDDW+AXW1rYXV3RtWaUqOtQjn5LH4es22NB9WNaTNPasmiHW+Fve78dcvgO5gLrwwuLZ55WGkzO+teuGWnT7FJp8VvsJtfvbYG7qnM9+pnkFhU7MPubW0/oWgPcfEraYk016dO2p6B2i6ccWDW4baOxK4dd1AcoPZPiugrV6dKmTADGDUeKGhbMoUBTpiAFr8QL7ms23YYMy72KzINpSGJXJuKn4gfi2rYOBLhpOiunTZSaGsENGyNBj1cwpujeNEixoinQc8iKhOrjyWVUGYEeKwrxzmVm27Dq5BkVGF9Ms3nmtVUY22rsoAcplbrLFOVqK2t3Uqu+a3RRK2Plq6tMXFa4qEy1g3QXJDMAedi86eaumf8ARN5W/OJCXirurwmzp/nQufJoxLim23wVsd6odfYuZv7j5NavfPaXSY27qrWhTHMLj7wOvsSZQb3Oa58nRiyMItyKBqvEvq7zyWbVJECE+jbCMrdmpFy7tCOSwWIfTpOMPGwla/75Z6vU2rdjq4JGLXVS8eLegcrjuQs/DLBtlRAdq4jUotDKrXJtrWXPBdGy5yo91Uve6Z5BdDWpNrNLHc9Ek2VCkzVRMWvE05x7T4KMaXaASuhdb2qU/DKdUE0Tqoqk8mlDCTsrczsrKq2r6DofoUss80Tytg1LNtSZGi5/E6L7emQO6TqusczQrXYnYirbulEuEwj+BXlSzmLerqJ5LPYRTqOpl2xiVgXNMsrafjGHdG25AqQ7vc1q52v4lottarbhgkTqVzGIH5JXFQasqjvcl311aNxKxfTO52XE4jZltlWpP1fRMj2LfDwznyVTvHCmabjNMjQrDaW3Vd7GkHLvHJXYv6xjTEwFqcJqvseKnZzLKpjKVuzyKvq3y6yu6Lh+EYNG81+fVaIDiQNJX6Bxaw4PjPWt0pV2kQuCuqoNV0bStoYT5VScA8SYCu4HWF1SIEZUDXAbrKIFS3IW+E0rlNRZNjVDC6mTrEwixC1ZiFnXt6gllYQfJYgf1d2w/ndlbE91WjLhlbHP+WL5rx2wqYXjFzbEDsuMTyHivQX0L+kF/F3RuzDLh7TcWDzTyzrkgZT8ZXxX0uYM60xJl+xsNq7r9B9DXjl/C/SZb2Ti8W2Jt6mJ0zA/+692J54vHyjjk9Ej2g2PzQD7eaHYwsl9P8K6JynUSkuZ21y1XZa77gS3JxbA3SXIFP3QSMqN26UdkTBFwwVaZaRIPNc9f2JtKnZ1pn5y6QMLteSTcW7a9NzCJJ2USs5OoOzKV80LIurR9pWcx+3JIVQEgtIG6SXODojRNJDtktwiUAucPYkuI1Rv5pcS5FoLndBMJjmwlOQLeDKA7Jrtkp/NAl/eVDQo3boHkgSNUAyCQN1kWmH1MQrAN7LRzQ2do+9qNDRAnVdRRtza0BSazKT85AFtaU7KmWsifFG2Y1MnxVu/co3uoBLggO6h3UCCpASy4FE47pQ3VoBTKU4nMVKjsqDrJUghJ3SydVbqvJANXSokW5AdEVQ6hJc9VBOIKoEIVTe8UEeZOiGQr5IDugh3UUUlAt+6ppAardug+agqo4HYpfzlakqJ8CKEgKSgesxbzIiRl8FosbwJty016GjxuAt5k81T8waQBorcR+eO7LiCIcNDKFxhdJjuCmrT623b+FG4XLvBbUyk6jf2qtUCkIXgkqEwqzqsiwopKAugpAt26EmELnaqg6VMgpUAlUTAQsf2lA9IvQF/mis/11Y/WxfWA2Xyf6An80Np+srfaxfWA2C9XX+LkyaPij8k1/evKvi/+WGOf3p/2r1U4s0wmpHP/NeVHGDj6242Z1+V1B9apuX1tY3ZE0wULSNZRSOS448OlZfIhWxArBIUoNUQ5grBlAQ0BI3S69tRuqRFcSPBMbvKhaHEE7hByuJ4G6yzVKLS6lyb4LWNImIyu8135AfIdqDvK57GsAc6bi31I+YEGnz+SkygyHYktIRN2CAhumsShujmAEDFEDXEkao0BsTW8kpia3kgaFY2Kg5IiICmBt+GTF8fYuqa/tLlOHP46fYupptlysMkBW10GEEqwEDSZUHNADqidoAgNiJAzZMbqgJiezuhIYmg6ILdujbslpjdkDW6Is/kgGyJgB3QG16azVyU1iawQ5Fch80xmyEAFE1FINGyJgQjZExWgNaEcJLCZThspFgaonbBC3vhMABdqgMbImbqmjUBMDQFYGNlY3VDZGxkwUDGohuqDcqh3CLNTjf8bHsWEwLOxkTdN9iw2AKJSjU1o1QNAlNaBKpKJMA0HtWxwH8ZUWvaO0B5rZ4I38JVgKLruq3kZgAvzv0kOOH9HHRDjOI0K7ad46iW27SdS/cD61+is1gc18afdEeNmU6GCcOUavbJF3UZPKOfwW+McmWT44wyzr8Q49a2tJ4fWu7lrWgCYNQwftXq70c8LngfozwfBAGl7KINR45uXnv6IPBx4v6XMNz2/W0LJxq1CfGZb9i9J8Xc2mcjZiYA8F5/WZ8f4vQ6XHsbhzwWvq/O3Kz8JpANfVOzisCg3LZwO8Qtt2bbC2gdkwvGl6kdoOwimbnEK1Y91ggFbPE63UWL3/PfoEnB6BpWjdINQykcRVYdQZMBmpCyza4OavKjaNMvPzRokcP2pfWfdPb2nGAgxT+EltuDlLnToulweyDKlCkNQI964o/J1Z/i3NekaGH21Bg/CVnCQthWotfilBg/F0Kcu9qB8XGO27B3aIko6ZzNva+2d2Qf/PcvVj9OLJm4VTNepWuHaEnKPYtj1LfFIw9gp2rJGpWTmC0Zpn7KRRblqveeayMgI2SqxFOm5+zWiIQKY7NVJ805IsWl1LO7UuMhZJGmiCADKZ2haXDyb3EKtc7NMBbS4cWWtTxgwsLB6BZQnYlyLQy6ncWsxJ4oWFap84iAtnX0piFoeJa2Wzo0m9971EpYj29Xw5TDu9UKRjIltnRPzQCthi9ECjY2w3gOIWsx+r/CmNB1YN1zZ9m2LT49dfKLpo5MZC0WEML6te4O8wFs72mXZ3fOI1KVhlAMogRAlc3J0YswdigVpMUuzQpHIPwh2W8u3BlDTTxXPU6Py7FesiaVLSOSqg7B7Hqm9e8zUfqQeSzi0U2l0wZTQ2T4TqtbiD6t1V6miNtSfJVkY99jHVuyMknaQsagy4un5mkkea2dlg1OgQ+p2376rYim1ogNA9imIsa2hhAGtUyVlMs2MEt08lkZZMq8vM7qaoY1xasuKZa4bDRaOpSNJ5a5sRtK6UhYd9bC4YTs4c1EwmOzShuYgIazJGVPo0SKpB5JV6eouGn5jtIVOLTk/OMUpdXe1Y8Vz+O1X2dFt7Eim6CB4LqcRtzUxqpSWoxW0llW3qDM1w0nxWmKmTMwy6ZXt6dWkZZUAIHgtNj1p1V6Kg/Fu0KbwvSfa2xounsGAFn4xam7w6rAAc3tBaY/kz/TiKFoba8qgDsO1BXPYxSfTvS9vfYwkLrLaoLi3J2ew5StTi9DNiAqR2S3Kutm0XEFwcXwe1uebKkP8lxOIUDRuXsc3sk6FdjZ0nVsGxSjuGvDgPDVaPHWh9G0rNEAtgnzW2LBoMkEjaFl0XaAJTtdTujoCStI8sMmHfMy1S7wWZbOz24Srunnkcyqw12aiaZ1c06rdm5/pGwr76cM1curqWq/HuFMZr4BjVlfUKpp3FrVDmnw1C+iLyxbc2Vei/uvBEe5fNeL2vyDF7mgSW5KjtfJel0ud48Xm78OMvX3hnHaXEvDWGYhRqis2tQYc4M6xqs87r8W9DriFuPdC1hRc/PXsR1TpOp1n7Cv2yo2NRsSVfKKmmceGOd0pyY/mlKqQJVTdNS3CSUTBI2KBwzEhOIAQkAKJW8NZjNmLm17Or2CQuae0tdPNq7XINdN1zmMWfyW4zAdl2qqcoad3ZQk5hKc/KdwlQPcixR3UjdXU0Si6DugEiQUhzNVkSEt+6iQpLfuU12kpL+aqE1NldCg65cKbRM7qyw1NBuTC6HDMNFnSD3Cah5qQ+wtG4fbhg3O6yM6F2snmluJCsI56EmWqjqrPdQLVP2Vqn7IEndWzdC7miZ3ZQBWSE92p1QOaNdEC1TlakSokAdklya5DlBVQI2Ql0EonaIIlBYMhAd1Z0QuQQ7IVcqkFOS1biUDSSSgsjRLO6skzuqQUdkKJSAgv5iSrzHxVII5xa3TUHcLmOI8HNNwr0BMnUBdMdDI3SqkPkP1B0QfnpqTLYgoVsMZw2pZXb3gDqnrXqmQrOhL9URACU8bpj5BgyEBdlVNO6qpsFcXnlF/SBJG6Ywy/VB6TegL/NFZ/r632sX1gNl8n+gFr0RWf6ysfrYvrAbBd2v8XJLRcVmcKqjw/wA15U8YD/pXjZ/8W/7V6rcVfkqsfCV5U8Y/yqxr+9v+1U3eF9bUz2ijalEw4pjDIXHHh0iUUUUoRW15GkKQia1ATSUWZDOsK0BxITabcpkfBLbsmsOqDQ47gbnA3VBozfObyXONJiIg+BX6C6iXOJDhB3BXOY9g2QitSgAd4BBo2+e6ZEgINJke8Ig5WoEBBTAJSsya39yUGMajGkJdN0hGHSUkPHJWTOiVnRDUEqCW84dAF9oZ0XVt7JlchwwSb4z4Lr1ZWxAyjiEtqPMhaxuinNogBlEDCLDBhNp67pTfHkmjaQgIdlGx0mEDdVbNCiYMOgTaYlqVEjdMpmBCEzBmwRjQSgAzc0zLpCK3BjDoEQPaQMTGt1lWpSZsxqMCBKECEY2CUgbdUQ0QtRIGBsIg47IQ7RW0SVMAxIdKdTlx9yBrdU5ghWFgQUbdUKNjUBKxIVhhKYGQB4oLbsriSFCdQiAlBqMY/jjR5LEGizMZbF40+SwxqibGxqYN0NPUImiSlIOY2SD5rZYMclSp5rAYIIHmtlgzR1lUnWFFQifDbU3EEuOgbqvL70wuLG8XdMuJPpvD22pNqADoCHFemfEOIjBeHsSvj3aFEuPwK8guNscbj3FWK4kWn+EXT7jXcgla4xXhn5fYX3PPg51rh2O4/WZDahYykfHQyvrK8aHV2jfXmvyb0ReHn8N9CmFdc3q7mtmqPB5jSPtX6sHmpcEkc14fVZcsu73OnwrFn0Qesa3kQthcDrn0KAOkiYWDQg1WrNwt3ynEzGzBzXBPl1RDpbZobVb4MbELncZrG4vKh0A20XRlwZb1a3KIXJ3NUDrC7Uk6FZbJqG+uItrrCl8pxTOWyxgXX8P0+uvxpAaJXPYHQ/BuqbDzXU4GzqW3FYbNZBWOGMeZX2TPg+yeDeYjcToJaPgsqjTmzoUTo9zs5ha+zBZhsnU1qvJbim0ffCiAJyNghd2LimWyY3KwDkBCkeap1QNOT52afciWiDC4ALExF4NsGA950lPMlYFcmpeU6XvVqVtnNHVMY0DSEWaUTgCT5JQ0cZ2SllXDespmfqQ0WhrGt2ARkh2irIeRRaCbmp2QAtBibflWL21HkztFb26GU04+cYXPiuDjderuGNiFjMyky9ripiJqOMBmgWgxGt8ouXvC2dQ55nc6laU/jo8TC5c7mG2IKjMwd5NlKtBFNvtWbSZPyrnDFjWoimPauepbXTFxer1No95jXQLEwqj1dqCRq/tEp+Ng1ero7gmU6BTY1oEaQotIK85SGblLtqApsg94ndR1QmpA3TGkgiVaIsNB5DQK8qFupjwQ3Ny22pl7tQPBa1EeA1C4QhoVhXY1wEA+KvMHmAgEklC5qY3noqdB5KKgYVSi0mQ2CFqOIaWWhQLd2ldA9mUSVrsYt+ssyNJbqs8uw/O8Rpu9a9PnNWt4ppG2aKng7dbe6JdxSHcgIS+LbcVbGoCRmBkJiny1OHU81M1AACRK09fEX2uOMoVHHqXtO/itzhtJzsNbV2gQua4sBfTp3DRDqbgSVpj+Ss+GkquOHcRXNu8xTqw6n5kzomXrM1IT3m6rF4xqTb4fiLf6M5nEeGiynVW3Fv1ocO0wELrZOdwcNba4u89wtO65O4qC7wJuUyaTiD8StpdYs60w28pN7JcYM81zdvcdXQqM3a/VbYufItwzNJGqK1J6yCrpABg8EsOy1wtI8sp8DuezU0EwsWx/A4lWbycJErOqjM+VhVXBt7ReNA4xqt2TZ0tajQRIIJK+f+kyxFrxXcdnK14zL6Bpt1mYX49024dkxO1umiG1W5feF09JMW5+ojljcvor7n5j5zY1hNV5cHkPY2fBoX2M8yGx5yDyXnP6F+MVMI6XbKl1jm07ig6QDoSAV6K1CGPMbHWF6Oypm3n4fiU/mkukJ+5QOaCsYXJJhJc46mE126AiWqaCw4u3VOMK4QVNdFEwJIWFitua9m5oEk7HmskgxuqqOMDwVaRTiarS0xzSy4gLYY3Q+TXYMdl+x8Fq80DXUqq+MzKn1CTyS3a6qyZQuMBFwgoXOJVgwgc5BTktwlpPNMcdFVFhrVgxupKiiWXhFgatXrXTlC3hkCOQVULc0KDWAjzV1DsOSlWwBxcCgejAiUB7RhCwoXPOys9nRA5pJOqJuElCXEqyIQxuhcFnWVReWN01VndDU1CJ8hzEqnOMKKnbIAzKZlSomEAOcZVZlCOapRQoulUodEBJAlKFuid0LoVOJKDPBSgSiDrgORU60eBUSBJlDGXVEqdsoCzqooqnWEAl5BVZz5Kywkqsh8kAqKHRUXQEEdsgJImNJVl4KHdBiYnYtvrVzHDtAaHmuEuA63qvpuEOB0lfohdGy5ni3DJi4pCPFKHPZyQlueZKoVQVTtSSlCBxChcShBlQmEFqw8tqDzQ5lA7NUBQelXoAunogsz/3lb7WL6xb3R7F8m+gB/M/afrK32sX1k3uj2Lv1/i5Mmi4qEYRW85+1eUvGbv+lmND/wAW8fWvVviz8k1Pd9q8ouM/5XYz/fqn2rPb3X1tWJMlNpmEunt7yjbuuR0mSFEI3RKaQIEI2iRolJjHQFNCz3kW8QgaZlE10FKB65T4q2khDnUzqof1g8UqrFQFhEtduhzqy7Yq1DlsZw773Vc0fg3aysBp58l2OJ2jcRtCwjtBcfWpmhVNM8lIsHVNa4FIb3gmU+8omQ6noNUTUMomqAaY3ulLTWd0qBt+GBF8fYuukLk+G/4672LqleO6KMaVciUAOiIboUNqtQKKaSYO6mg9lLZsEamlZmhsKJoM7IWJo2SkTIm7ImglC3ZNZ3VFKiboU3lKSnDupSKE1NalNTWqyTEXIKhsrlAbSESW3cJimgYEhG0xuqZsEYbJU0GNMlNZslNEFNZsgMBMYhGyJiBrUaBqNBI1RtVNRBBqMa/jY9iwmArOxn+Nt9ixGIDpggao6YMjRUNkynsEDQYc32rZ4JrUqxrutY1sub7VtsCp/hqnkkolyPT3jo4d6JcbvHENZUpmmSfMFeUFlQq4pcW9pRZ1laszqxA5yvSP0378W/Qbc0g4sNWu1sA77r4N6GbJmJdK3D1plABxBrcp5tkLWO2Ns8P5TT1C4Hw4YXwbgtply9XbskDlLdfrhZ1nL6z3O2lZLqXyegymzRtOiwfYkWm7vavmNuU5Tb6bXHGKbCmcrXO8FseFGl9KvWI3OWVp7qr1Vq8/1V0HDtPqcLpn8/tLC2vFtb94t8IOurjC5O+nqjHeK6PHXZaNKj46rnrgzUa1c+ybmmmEVLNs2ZLUDYFb6gRbYI87dY6JWoY3LRY1beq2ba0t+T3Zltj2hTZPemTb0zSq2lCNGtzFbDDHZrmvWOvzQsOk7Pf3J+ibl+pZ9g0UbJzz84Sto8MeNhpXJr4w9u7Q361slzuDVS7EKhdzMBdEtY7qTFJIWFSbnxJx/NWYR2C5Ydi7Pc13eB/cptWmcBoSeW6RcVgKL3A6ATKO5qZLd7/ELArPnCS/87RLWiGTbP8AwDXu0BO6yC4DmtbcVTTsrVo3cs90Me1rubQpWKrQarB4ElcjbPz4hfO+btK6rEqwoAx3gIXMigba1rVDu8yss4qFsYtiOucrxroTCx6tJrb1rZ1PJXWbDKB8XSpVYX4vRA/+aLkmblrHYVsABeZtOzCwWdmmBzlbKmALK7fzL8q1ypPZpHdjXDA66Y46tHNSo7M4QmVmdpJIhywWYrjNYwmB8lsFK2qvS6VSXgeavEjPbJcVhY4wiyJGpWYx/aWHjL/4GVac5BYRVL7JsGSBqiw+v1lWuCdjosPAqv4F48k3DTF3dDwP7lHKRswQRKpxVdwDzSi/VTyDakELFu29ZTqDyTM0oK3cq+xVnuPzylT6zHXvPJYXGTuqpU3zDTp7VsKdF7MVfn0CxOJ7c3OHOaBMOlpSOwGztgOHXFwyu3I9y4/FKQuMPuKQ1LmkhfoVhQdUwOjSI7T2arhrxvVPr0nDYlqvj5RPhxdKm3FeFbq2ccz6eZoWBwxdi84afUOrqDy13kAs3AX/ACfFcQsnd0y+Fp+DGGhxDj2FO/FVAXMHmWrtiGEzTTY3aU61u5zBo7XRcmDlDmj2Lrblr2srU3HuaLlKoy13jzW8RTnyk23khG6lFQHzVW/NZBbmKtHlSfAXiDK12IsPyanUG7TJ8lsKh7QHisfEGfwB63ZMii/rGh4X5700WxuMJtaw06t5nyGi7qyf/BguX6T6RuOF7gxOVToy45xDPZjywlw3QfitxhHSZw3c06mSb2lQPsc4D969Vc3WMpP5lgK8i+C8R+9fEeE3DnZG0bunVJ/skH9y9Y+G74Ylw5hd01+ZtW3Y6fcvayh5OM12bIboXIhuhcsfDUh4MoIMbJr90KBOUgHRKeDKynbpD91FhJKB/dRHvIXJQ1mN2ourV2nabqPNcoSIXbVG9c0t8iuMu6XU16jPByrRHYiUL9QFbVVQwAqr2A6JbiEZdISXbosF9QAGTAC3GAWk5qzh7JWnpU+vuqVLk8rsaFJlnbikN4UwiUzTqkvOqMeHglndTStqlANHIzshSkWW8ydEJKip+yqrSiRKEuEbqkL9kKVMlC9W3dU8ovj2BKpx0VyhOyLx3BIAKBzgCrduhPkYRPZJkaIcwmJ1WLXv6NvJfVAjVa654ntRoxmc+SIbhzgZ1QOcI3XPetQ/7OVQ4qYXQ6llCDflwHNLLgTutZRx+zq6Z8jvArOZVbVEtdmCCzuFaiigWHDxULgeaBVKUL5FDs5U50FC56UDcRBS8/mqLpCpKFuMpTydUxAd0oCydZRbKKidFAEuAKTd0xdWzqLhIPNG4wh6xQPzy/tTY1zSO/glAgNiV0XFlgHMbdMC5pBYMKOIVKnFBchVTIzoZUp95B6W/c/z/wBT9n+srfaxfWbe6PYvkr7n9/M9ZfrK32sX1qNgu/X+Lky8tFxV+TKvsK8o+Nf5WY1/e3/avVzijXDKvvXlHxqf+l2M/wB9qD61nsXw7NS12WUTamqSDKsbrlp0MgP1RZ0kBFKmAzOjBkJI3TW7KQbVcwgVjUoCD5KNAAAZRtIKrQIDRRRRWBMMAjxC0HEdh1b6dSlq3ckLfDf2oLqg2tbupxqRAQcS12aSjYhq0ja130TpCJmxUTAa1PZ3QsVpKc1xjdRQamN7hSGu8U1rpaoRbdcO/lD3LrFyHDZJvwuvWmMFojZyVABWBqlFwYFagUU2znyazYI0DNgjQGxNGyx2Ep7e6FIYzYpjd0ppRtMFAwaFNa9Y+doOroKIVGj57fiiaPHeCc3f3rFbVBPeamtrgmMzfipopkKIBUaN3t+KPOyO+34q8UgbE2n3kpr2R32/FNY9n57fikh7Qjb3kplRn57fimteye+34qoezYogEttRg+e34om1Wz+Mb8UDANQnMCU2ow/Pb8U1j2fnt+KBoCtrZKW2o0/Pb8UxtZgMZwgPJqEYbDSg61p2ePemNcwkAvCDSYv/ABsexYrFl4uA65zNdMLEYgaNkdPcIGpzGiBogc3vN9q2mBCatUeS1rR2m+1bbACGXD57vNSiXy590Txg4fwXgeHNeP4TWeY8cob/AP7L5u9D/BWY50yYQXtzdSetP+8V+y/dILsVcS4UtZl1I1nEf2gyPsXCegTYVLnpYNcMllC2IJ85KvtnjhaNWMzk+/b+tNaoBspReKZb4uWPfaV3+1W4xcUANoXyuU2+kwOvnF7GsPznQuzwxv4ChT/NauMvTmvLemNy4FdphgLqkgxlCytsx8cfmvQ381q0tT+MBbLE6hdfOJ1O0rXHW4ErDOe9r4+7a0m5zT9q3DIfftB2pU4Wrsu1Upg8tVnNqS64q/8Allb498WOXebZNi8/JKjhu90LNxCv8mpUqLfzdVgWDuroUgdt0d/UFa5BHdAWseyqsLindSeZXRCu3rXMncLmGHI8O5grNoXs3wLtQRAWsTTOe7fBsOLvALBw12brz/XWY+oG0nuJgRoFiYS3+D1XfnO0Uoo3EXZLV58oWDePyYXRb+c4LIxt/V2mp0KwsUeBh1tA7WYIsfcn+EWrNtAixGu6pilvSnQQsetUFW+oOnstYNFjVa4rYvmmQ3byVMpoMxG46ysGfnFavH6mQU2Dcp76nWYtSYNQ0arBxd/WYixpMws8ptfDyTkD7u0pjfcpjTnxeofzRCLDGiriz3nUU2wPIqrEdbc3LwNfH3rCY720k2rTyYS9351QrUwt1ixFHDKdMaSZK599Qs1J0WeS+JjzmSHCCnDZA4SViu1rNK1Y+R+xY1hrRonzKa6pk+VGdgYQYXSL7NhnbUK1jYN3WDjH8Qes5vZ33SMUpCrZVQByUSNVgdXJVczyWbYt6rE7j+s1auwd1N3TcdAd1uKRaMQJ8RCQM2puPJa11SRW/qmVsgM51WrptBq1wTIM6Kwzqb81JjvEJNd/V0XOUsTmtGzrugxD+KlBx+ItAxDMzWUq4ol4IdyCfctyX9CdnFNxWiaVSoRoC2YUWCsXsNvQ10HZK4njC2FriDwNnaroLOu6jhQquJgVgtRx2WvDawG7C4fBaYRconw/Ibiv8j4yY4d2qAwrEtD97ulmm0fi69N32KsTJqXdteA924yk+UBXihFPj3CbnYPcGz5F0LviHPkDiptAYxd06IjtrhcR/A3hXZY68etV7SPMAj4rjsaym+LQNpC1tzyq1dmErJcsWxIayDuswgFXx8qz4Y9cwGHzS7wRYub4pt4AGNQXmtu6eQ0WzIjDvxNNYHFVBt1g11Sd+YSs3DT+CHkqxm2FW1rDxpkJritkGX4S+baDAaj2nQNDj9q9Xuhy4be9F/DbmGQyzpD6l5R37DY31xTOkFzfivTb0V8bbjvQ7hdVjs3V/gfZlC9zJ4tVL9cc6Wx4JDlkQADpqlPaJWLSJskslpQtGiY4kAhA7uqJSB+6x3CSnu3STuooJczVKczVPcSlOJUhBZ2Subx+3yVmv8V0zicq0/ENPPZtcBq07qKHNkauS3c0zxS3c1WYTZTt0p26Y/YpW6qtEtngNn1ly6qe4NiugccwkrCwan1NgxpEOKyiSQrUjLuo7pJ3TNyUv5ylnUqQPROS3kyiwFT9laEqtAFTlb9CEoOJdulCzslvTTslPUJiQu29yW5+RsROZE5wWJiWINsLbrAZdGyJtd5Xp2NvnqVBps2dVzN/xBUuHxQ7LVhX93VvSalQmHbBYg5IRKV67qzpfqUuFb9kEouJLepmPiqOqBRbJkN18U61vri1q5m1SBtCU/QoUHUYZxC26JbUAadsxW1nM3MDmb4hfn75J0MHxC3uB4xUaRbVjLDs4oOjCB6tr+zI1B5oSDMFALVC3MriFTiRsgmbKge9AXEndUdUBZyrmUokAo58NkEdugqbBEqcJUUFgSVTmKzoQoSSoGFilv8AK7Oow7kSuBqzSqOYd2mF+jHVzp10gLhcetza37iWw1+qgYMyhcqD5AjRSZRFoipv7SA7KN0qBC3ph9z9/mbs/wBfW+1i+sxsvkz7n9p0OWf6+t9rF9aLu1+HLk0PFOmG1f8A5zXlFxl2+LsbI2F5UI+K9XuKB/o2pPMQvGnjTGLqz4+4gh5LPl9QZTtuqbezTF0DWxOoPsVA6rV4XxBRvRld2KhMQea2hkO8QeYXNDcbXGQEaWO8OaYpFgwiFQ+SBWAgc0yiBhLa6EQdKAplENEAKvOiak5rpRQPFY4fCYHyhUmDdG4dmeY2SmnVOYc3sRDmeI7Tqq7KjRObdakOjZdji9n8qsnARmbrquLHZqvB1ymCgcDCY1xLQktMpjXaQolEmN7Tk0dgaJTDDkwmWqKVtuuGjN+uwXHcNGL6V14fK1x7Fia8lMbqktbHgmtMIzuRtcSiS2mCmAyFWVjGmGo2mUoO0hMapgEBCYx52S0Td1Ic1yY0Tr4JbRMpjTl0QaPiKq9j2Fri3XYLVCvUPzz8VsuIzJZ7VqWKPC/lksqVPpHfFMFapMdY74pLXJgEmVFyHsq1OdRx96cHvPz3fFIaIKewSlyrIxUePnu+Ka17w2c7vik5UxuoAVolBoqvHz3fFMZWqfnu+KUG6I2aK1h4q1Pz3fFNY55P4x3xSG96E5hg+5A4VHj57vimMqP/AD3fFJbqmsQNa5/57vinsq1BpnKSxqY3QoHtc92pe74pjHPB0qO+KXTTWsJQSXF0lxKaxAGGUxrYQNY2U0ZgBAkIabdEyS0AIHUgSWzpqttg7JdWjeNFq6ZktHhqt1w+Mtw4nbf60RL4H+6EYu266T7K1ERQosMe0LpPueWGtN9xDf5NWMcGnzAlfjvpoYzUxrpxxd2eaduynTjzly+i/ufOFOt+jzGcQeyG1rt7A7yyhN8x8troi8uz6RvhNx7ShqOHy2gzyTb6mRcNMiCsS6JpYnQnUHRfMS97FntHWY1QJ0gLssMdlZVI9q5BlM/fWmOYEyusw8xaVHLKfLZgXTs1Wo7msKJqArIrElzjyWOO8sM/K8eG4sIFSf6qa1xFg/8ArP3WNYGQXcgyVlPEYdQGxLv3rpw7Yssolmt7NEeQCQapB5LJeMrCPZ9iwyJK0j3Uo9pzCUVv269LNoAeSXTMCE1ghzCORV4m1GfeXnWONMOho8Fn0KgtqVCkNQ4SSVoA0uqAE6ytld1wK9vlkBoVw7iQZ6LW+Mn4BYd6/NaWnM5QSsrGKoq9SRsAZ+C1rqmdjQR3RCzme4rrCDm5xsse1P8ACqtSZRVz1bSTssa1rfwau+DrsqTLTGLMwl3XX1aqdwFhVHividR5OjRKycFcKdvcVTrotVbuJF3UOngs8p7dl4imywV2S3vbjxJ+xHgFIvpPqO5uk+xYlrUNLh8mYLzCz6dVtlgoIBD3aaLK0sXHLsV6gpsjK1aHEHlrKIG7zBWU1xI6x2slYeIA9fbM85VZlfGGwyw0JZbMpp7oQkaDxKioWaLE2ihZXT51OyysPpilY0tTMLE4md/BRTboXOAWxtwBQZI0gLOfIKfgo5odTc3k7RINXNULW7BZFNwBgmZUJcw9uStlOjqZ081nUq2as1xiYSsYomjiLnbMdsgBgtg7KYKltBczVa0LDoGLyq3cGUuk8mu0zpKK1eH3dUj5qm4TUsqwqRRc3k1xCl88OtjCwKF0Gi5GvYdJTa1TPYdYDILc0JaKaO/oGteWhb4rI4ipmk4H85qXh9y2s+m5xnK7KmcR1RUoEgy5nh5//or1A464xZlThjFSyM1m98jxI8VqeJb83ljYOcAOspkQPYtdhrzUuOLLDNJqNqPA9qK4eLjBsHmZJI15Qt8cahSZ7OCqYeX4TfgTmp1szfq/yWt4je6nf4FWAlwqM+syulv6rLGljDSRtIAXKYvdMu7PCHBw6xlZsz5FdGHhhkVxAcvHjnO0a6iHH2rj7+p1t/Wqf1jout45qNpcQNqAwXUGwVxj9XOMzqVowky1MPAlbKRC1NB34QLZNM6rbFSfBd47stQV+3QqT4IrvVrUNXS3qHyWrOpY+Hdxw8Cm4gOwDO+iXh4gPHMpmIgmiwjxWd1ncGUTOL564vofJuIrsEaZ5E8191egRjLL3ozvsPB1ta76g8dSF8X9J+HmhizLgCG1Gz9a+gvQH4o+9nFuKYM+s0MuqbMjSdCZkr3Ym8Il42cccql9zhhdDtgUuoITy0BzzPZk5fNJqCVROPglzUt2gTHOS3GQoWLdukndNqHJqkzKBbzASyBEyjqCRCUZgBABgiJWHiFBtezqsJMDULJII8EFYSwjxEIOIBMEHxQuTbpvVXD2+BSXGQqyEOdJhVRZ1tRrfE6oKhWbg1Prb53gAq/tMOjZSFItA2AV5dER1dPJVsFf9Egc3KUr5yZUfqk5u0oQpyU/dMc5LdqgFDzKJDMEoFntFDkjWUcQhL+SAHOhKe5MdqlO1MKshNzVp29J1R7obGi4zEL917cP17AOgC2nEV31tTqWu7I3XPiATGygVUcSCCdOSDYAon80tz4ACJjyBxkwgJhFMlC5GlhOiEvKImQlncoITJQuMQrQv5IAe4goQ9wB7RV1NdUGZB0+A4p11PqKjoI2PNbwt0knVfn1Gq6hcscDGq7mwuhdWbXgyRoUDiYS3vKJ5gxulEygpRUXQq6zyQARJlWahA5KkDnckBisfJCa5J5JZJVNBLkDM5JV5kMKF0KJFTK53jKj1lClVA1bougzLX47SFfDao5hQiXCtAVu0QAmSNle6hCEyrb+NCoiBKjXfhQg9MfufuvQ3Z/r632sX1mNQvkr7n46ehuz/X1vtYvrUbLv1+HNk0nFP5NevFzpCk8d4+I/1hV+1e0fFP5NevFvpCdHHnEH+IVftWe5pi0Ic6gQ5k553C6zAuIOuY2hWID+RPNcmHSPiipkio1zSZGui5Y8N4fpbGBoknXdFnHitJgWLMvKXVkHrG81tpCsHIgdEAIVyEFl2qjXGVUhW3UoeDGySjQM5o9ERyXCNiHREIhDkOZOiZTdG6W1Wis5GvdLDz0XE4hbfJbyo0DvmV2u7VznE1AUa7Xojk07TCJpEoFY3Qu2Q0yUz5qUzdN+aiG54c/jp9i61rgFyXDn8dPsXVK4yAdEQIhI6xMaZaEDAZKY3ZKbunMKrIsDVNbolzCmdTAcHAom7pTE1u6kPp7FEhp7FEpjyiWh4i1dT9q1LAVtuIfxlP2rWU1XJpiNoTm6JbU07BA1u6axwBS27KxupVk8EFGxKZyTWIg0I2g+CBm6cNkFtHbCaAcyXT7yf4oCp6prQQQClUVkO77fYrBjNgnMAKU1Nagc2JEJrDCSzvBN+cUDRqihUzYI0DaZEIzrCUxM5BBk0gJBJjktjh94LWjeVSQBRpF5Wsbu0LScd8RN4X6POJcWfp1No8hTEWrl4eZHS5j3rX0mY/dwSKlw9k+OUlehPoi4AMA6D8K0yi9i4PmC0SV5tVScbxxzoy1Lm9kex5XrJ0ccPDhLo+wHCNvk9m1n1QufrJ44OnpfybK6BdXb4ArHxmlkvLR0aTusqv8AjPepjdOaFKp+aV4GT3MWxp0PwxqRrAW2sqkWzxPJax1YULKnWOxaFlWtcOts7diuXKalux6pOqxWvl2hWS85g4rDo7uWWU3NrQ2tlUgOE7shbG9lmG2sbzK0VCrkKyq2IGtTZTnuK3zP0TFt855dTkayAsTPJ3WJSxUNoEHdugQ2Nx8oLitsc77KzjTZU3ahZLCFisOoT2brfFhkIGHSmveagB3I2SJRNfCtyUZVer1lNk7gbLGa0+CZMoHuywVSe4xsRdFu8rHa3q7Ak6AqsQrTan2oaz/9F+5VlrgZY9nB6rhzWuqtH3oquGji6Fm0H9Xg8LBqn/RkfnFUyXNec+EW9EcyE3FKrvwdIbBuoWPSM/Jqfg4I8Rqfwx48FlPgY+UBsLAve1iNsPNZpfotdcv/ANJW3tWbbFtS4RE6oGtlxPgqPeWvxTEPk5ysMHmiGpxyua9/SpDXtbLoS0MpNA5tXNWA+XY1SnXmujDy5rR+bIVRpn3ItH1XzMLKsrxld7H+IkLVYhoy496Rgl3ntLd/iCFC0N/xJQz0WVANVo2vho1XYXVAXdi5vzgFxNwDQe5h3aVEr4+WVSeesb4ylYXXBv7hpO+yRaXGauAsPDbs/f2qzyKhafAhdRWxUTtqFl2F/nwBziJ7BAWgsrkPxDGWg5gGmZTMJui3hpzzsJVmYcHux1RceT5WO3GDdY1f2ZMjK0gfFa6wxAMtantWmtMUY3j5rZgVKJJ93/6q+KMmu4Sq/KOO8cpRm/Bub8Chp3rX21K0Gr6NRxHxXKcI486x6S8ZBdIq5o9hW1s7lhxKtJiJK7I8MHM8XXJGJXTWOzNcBMLmOsnqPBtUEBFxRjLW4xcNme0tOL0veQ093VbYeGWbfcfVRUxOhlGopNB8lyrhE+1ZVxdVrup1tYyfNY7tyrssimS2oNNFsA4hvmsBzoeFll+o9i2xUS4cXBsct0VbW1qexJLsxhOcc1Oo3yWoRaSKsLIvOzbOJG2yTa/jisjEP4q5Yf7h+edJWFfL8Cp3bW60HCfZzXO9DXF7+A+OsExim7WhcfhGz3mkhv71+mVbNmJWFS1qCWVGkR5r8JxjDn4Ji1xQcJLCS0L3NGXKOLyuow/lb2DsL+ni+FWd9SINKtSFVuUyJcrfqvmL0MenSjj3DjOCsTqhuI2km2c8y6ow6x9a+nKxyqZ8ueJ7EvEJZICKq9KmWqFg1jmGmqUBCYd0LkCXJTk1+yWgU8GUs76p7+aSRmMeaDjsVZlvantWBUOmi2uOsyXz/Nao81WQpwBC2/DdEE1KhG+gWoldDw9TixzeaDPOiW9x18Eb90up3VMBczKD5yJveKW8w4qZFOKGQhLtVFURJfOY7osyqUAOJ80okynOSnboBklYuI3fySzc86HksomBK5via9LW0qXiVWRoK9V1SoXkySlkhW/ZLUC3a7JLxqmOdCU50lAMwhcQBKI7IKncRcqXKpKYNkJ3RXkGY3QVXaCFb9wgcibsBcY1QyET+6UtFoR2o0K3nCt6aVWpbudIcJ1WjlHaXRtb2k8bTBRLvQRkbrqgmFTXAtDhsRIUcUAVDoUrMUbyhkIKzFUdSikICRKC5hU50qSqcUFZkDiSiJ0QoKkoKrBVoVGnmExyGJ96iUS/Pbpop3dZvg5KLoWXj1IUMQf/AFtVrg6SqoNJJCtutQIZhvuQ039pB6Z/c+/5nLP9fW+1i+txsvkj7n1/M5Zfr632sX1uNl3a/DmyaXin8mPXir0h/wAveJf7/U+1e1XFP5MevFTpE/l9xJ/fqn2qmzw0xaQ91A12V4PmoCSSiaNVzQ1ZtheVMPuRVaezOoXd29UXFvTqM1DhJX5wRIhdbwjfm5t3US7VukKVZdCxNGyUNEQdA3UwgaJm6UXHxUa8g7qwyVEtr/NXnUBo2VjdACibyVQ4bond0IVJlAwbLVcRs6+zzfmrabNKxL+n1lhWZuY0QciNkQdA2SiTkAntc1bTMKYD6Zl6aefsSWENKaHAgqw3XDP8dK61chwy7+Gn2LrZQW7vBZDO6EjdNpu0AVgaY3ZAY5JlMSEB/NPsUp95Q7KM3QORsdACTKtpMoM1hkIwsem6GnVNDpaPFBo+Ij26fYJ13WrYfJ3wXX1KLbgAPaHRtKD730h8xqDl2Hyd8E1p8nfBdQzD6P5oT22FuB3BKqOWafJyY2SNAR7l0/yKgPmo2WdCe6Peg5dubMN/gshjdNnfBdMyxt5ByCU4WtEfMCmByrT5O+Cc0+TvgumZaUfo2o/klIHSm1SOaAkzB+CcHSIh3wXR07aiAQWBOp2dAnVojyCDm6Z1Gjvgshgb4H4LpGWVuN2/UmC1th8xBzLT5O+CY12uzl0gsaQ5BMba0g0dgHXdGTnma8iPanMAgrMxWmynV7LQPYsLN4LWPAYwSCE1jEtg0WRS1lBbAEwbqgAFcEanZRIMlvZndvalfgHpm8cP4b6MaOG0KobWxOsKL6c65C0kn6gv3tzmkdp2WkNXvOzR4rzs9L3pMbx70jus7WoX2WHg0mAHRzvH6lfGEOT6C+EvXnpJwTDHPLg+qH1IGnYIj7SvWWowU2MoDak0Ae4f+y+DfQE4BqX/ABRf8Q3NvmtaFMNpVPB4Ov7l93Z5ZmPfJIleL1ufL+L1+k1V/JgP/C1WnzWZilt1+GHxBkLEt25w/wAWlbZhFa3aDqMsLyMnq4tZf1cuAUz85whHg971li1nzm7rHxwClh7aYEFpWrwC+NO4fTLtXCNVx5eW3F0z3A77rAD+05AcSaK9Sk6A5o3WG69aKh7SqvEU2PXpjKrSATutT8rH5yNl4wRJJKEtu5wIkIrW5yVgtdTvmkHWEbK7c0g6qY7Sq6mjXDnanRZYyvauao32Ud9Z9tiTY1cuvHJz5Ytt1isOkrFFbMJGqhuSynUdHLRX5K8Wf1s+5DUqQwz4LVWF+a1MknWVkVq80Xa6wqzl2Ix7sa8q5rIj+spWfmsGt8lrqtZzqZbm0lGK5NINJWXJtxZXWZcPDUi4fmw9rfApBrEtykmPBETnoESonJMRRto/LVYTySL2r+Nd5orfQ6mVi4g+KDvaqTlcJZNo6bdp81hXj/8ASVNZloQLdg8lqq9TrMVa2Vms3MwHOXJYzdF948Dkuqe6C4fNy7LhL25BvavtWeWS2OLpOH7NtC3FYd5y2bCRV15rBwR4fZU9NIWY2pnq96SFpry7E9pc7iPYF35grW8Mv/0TS932rNxmrlF17CtXws/PhFL3fakTcn6fo1u4PtKeXwXIY7TNG9eT84rqcIeKtiCNIXO8Ys6u5pundWz8K4/k0FpcZMQjwWpsbwM4luDMAMMqOv20b9zy6AFytxjXVXtzUB7TwQD5LB0ZeYbbC7wCrjlTOMpBhXh9+KXCtWXbuK5SniooULmmNDVBlYRxetTshaDuTJWuOLPLJnDEuqa5mbR2q4x3FDKvSMzLV7NGgWn3/wD6JWM8Q0rGzq131A1rWnLrzX5FhnFho31/f1STWqnKz9y9DXpcmWx2WAYqLvj3ELnPNMOc4OT/AF2o2Fzd1Xduo4kNhfnlhjVbDmVsk9bUPaPPVDTBe4l2pdrqurhXZj8yf02tW6N9XqV36uqPzJ1HZYNAZYhZlFwUTFKzM5eT2vQ1X9sJZqBsP2aNwl21Q1XEv1HJQrKOrdXVB9yyX1O6PHVa65B6yAecrKpu6yu2dRC1jwhlFswVdXvNVx2iOSqttTPOVKyNGWqE+9M2ryk1uy5vJNvP4qY2Vf8Acpk1lu1xZmYYI1XGdI3CpxWh98bVk1qY7TRzC7S3jIQmOIykEAsIgtPMLu15ccnNljyt+AYFxJf8KYvQxCxrPtb2g4OB1GoX3x0B+lRhPSNRtsHxp7bDHg0MHWmGV9PFfIPHPAQuXm9w5vbiXU4X5zTr3OE3LS0vtrmi6WkGCD7V6sZxnDy8tc4y9gDVByAZTm1D2nRW05myvivoD9LypaVbXBOMHmtbPIZTvT3mFfZGG4rbYta07myqtuqFRuZr6ZlseaplFd0xN9mU/dLqbBO7L9dzz8EtzQVmsUlv3TSISjq5At/NIJyknxKY8mUtwkaoOW4obN00+K0xbBct7xUIqUjzhaFzt58VWQty67D6fVWLG+IXInV7QOZXZ0BFBg5hoUwCcEirsnu2SKmsqQv5qU/dGTolnVyCoS3IzugcgU/dCifuhVREqpuEwnVJcdUFac9lxmN3HX3xB7rSuxrOy0nHwC4C4qGrWqFxntFADtktXJKE7IKekndG4mN0ue0okXCW5MOyS4mVUCodlFTnQECn95CreZ1Sy6DugpyqVZcCgc6EWiaLfzS83bHkmvSCCSfYi0TbvMCrdfhtL+qIWeRouf4Rrl1o5hMwt7mggE8kZz5C4IICtzpQygqEJGpUlSRzQA5slCRCYXAIXkEIcqAVFFFaExkFQOyx7VJHkhcR8Ela7cfxezq77rPJaAPh3tC6TjMZhSd47rmC0l0hVDTU0VU39pKcHBp1UpmHiUWenv3PT+Zuw/WVvtYvrcbBfJH3PP8AmbsP1lb7WL63GwXZr8OTLy0nFfZwxy8VekPXj7iLzxCqPrXtVxXrhj14p9IbwOPuIf8AEKv2rLanGWhDiCfajaUoa6+Z+1GHQsG1iLtFtOGrsW+KUxMNcdVqsw5o7Z4pVGPEyCphD9NcYPZ1CkSk27s1FjpnMExrtIVogG0BQtBjVUTBVslxVqBtbpurjzVjQKJQazVqJpgoGOytRA81FQG5zoinZLBzI52VJjuDc6BClVgcx081R7WqM9psJEDg6oyXNXy2VMcdEzEqZbf1h4FLYJhA0GYTB3SljSEz5pUWNxwzpfn2Lr8y5Dhn+PH2LrleA0bIm7oA6Ubd1YNbvCc0wkAw5Na6UDJlWNEAdqjGqBjRKIMjmgY5NGqA2MzApjRlEIKbokJiA2JjWyltMBMY4IGAQmNJIGqUDKa3RoSmdyIAnmmUmy4yZS2p1Idr3JS8eDGgA7JrdUpMY5EjHZKe0TCSGlxlNa6CgPqxmTWjTTRADJTGIifBrJkapqBoghGilyJuqMCPjKBuiMarSoQ1eNa1GH85a9vePks/G3ZX0lrwYJUjIY4xCyKRKxqQkhZdIt18ApB0wXzJDY8VHOZQpOq1agZSbqXHQALU8XcY4RwLgtxiWL3VO2t6QOUPOpPgvhbpv9LbGekB1bDcGq1MLwYktIbo6qPOFMRaJmn636SXpVWWD4dd8OcLVxXu6gLa1dh0ZyOq+NcEwTEuN8fo2dux95e3tUNZGpknUny3WfwbwHjPSHitGxwmyrXty8yRlJDZ5uK9FfRa9FS06K7ehiWNtp3+N1G5g7KIojeBzXPs3Y6olvhqnPu7HoR6MKfRP0d4ZhDGClcuZ1tzO5cY0Xb1eyG+S32K4c3qDca53PjyhaK5bkIBK+az2znncvoNcccKY2GnMyu4rYWR/BxybqsDDGRSriVsbJgFN4O5CyymG0RTn8VxBl+6uGESw7Bcg7EBbXbKjXQM2q2zmG3xm5o8nkyuexy3y3Rp0xpH1rkny6I8M3iHE32V3bXIdNKpElYV1j3UVMx7rhIKOpRGL8NOY/8AG0SYlcm+nVr0CxziXUzCQS6E8TEmASmU+I6jXA5tD4rhq1w+i7VxCJmIvy6nTxSkP022xtteCX6ws+2xVpJBdryX5LRx91s+c2gKzDxiMwdRqtzDdrilSh+sVsUp2gaatSJWZa4gy4aHU3ghfk9fi5mJ27Q9w6xuwlZmD8XOszDu77VPeCrfr1pjDqIymT7SnVcbz0nM0kjVcC/iCllFQPbl9qfb8RW9UktrN9kqOcnB2WD3gYXU3HcyJWxffZQ5pG64N+N9QWvDonWVt7XG6d01h6wSfFR8ySqbgVNfJFnEzK09bF20rhlMnQncLLbcB0QdCoibGR13sQm4iRKVDolAdd9CpGfRrABYuIPmnlHMqNeBslV5eN+agZ9sYoM9i0or5ccExutnb1IyNnZc5f1DSx0mYhUymYaYxEutruaAddCwyV+eVnh1aq4+J+1dncVz976rueSZXAOqZi4jnqqZQti7rA3Th1KDvok2F5/pSrTmQ2Qg4drD72NJPcGq0+B3wdjdy6ZGpTHtHZaYiZTGq7TVuWjU6rV8KXTX4eKexYcpjyKHEcRa7E7mSC0n4LUcG3/W3eKMBGVtzDfZutMVah+w8PuDrBrZ1K4fpIxxmH3FJkhzvCV1mD3VOzwh9aq7LAMea+euPuKW41xe+gxwy0QS5xK2yi4UxqJ7szEsZdUqPc1uUOELQV7kvHg7YH/Na443TqUXOY6WCRM6E+S5Li/jRuH0m2dKo0164gme43xKnTr5TUwrnn2dFeYxStaD7h9SabNJB3d4LRcZ8b2uDYfSY6rF1WE5WnuhfmOO8VVahoW1rJtqLsxcT3nrnr27rYpdGvcuNSpEDwAXp49NDiy2T7tlxLxTWx95oUi5tDfzWtt6TuzImPFNtbJ1ZwLgWnyWxZQZRMEjRdkREeGM91W1Il0nc7ys9rGsA3JJWM69o240Bc47BqZRuBSoOc/vHaVXJeJiIZbHDNllOb2Fr8Ppuql1eodBsFmmqANlzyXZd2/O3q2HVxWQ0GkxrY5arHtaR6wvcJ8FkPJc107lRCGIHF9yQdvFZtq38J7FjU6RDpJWfbUoE81YZJZBnxQ12wGeWqOZhDc6AHwSxV3tTPmjuv4rHkgvdG0+eqK61tvcp/3KZNWHZBCbcN6ptJxEhx0Pmk1CBT21OgW0u6GfBmmJcwZgupjdNY9r+szTtzXN8V8D2/ETOspZKV3y0gFdTR/C2LHT251Kf1c5STJGxV8c5x/ak4RlHd864lhF1gV2aFxTNMtM9oaFfsfQJ6R2M9G+K0LK7rVL7BqjgypReTNITv7FsOIuG7biG2NGvTzuHce0dqV+L8R4BccL4o+jVa7IRDTtIXo69sZ9peft1Th3h6yYHjdhxFhVviGG3Da1nWYHU3t21GyynyPdoV8kehD0wOua7+D8RqgUWjNbNeduWUe/VfXFUEkzEjwUVXllEz+yXJThBTXGAkvdJUFyQ/dLcdCmP3Sn6BGjnOKDmdS9i59+sjzW/wCJ96XsWhImVWQNBs3NP+0F2jNA3+yFxlrrd0h/WXYl8jTk1TAt7kl+spjuSU7mpCjslOMFNOyU4SUAzqlucmEQlOQQtzICIKPMhcNZSgDt0k7lNO6AtShi4gclo8jm0rgiZz+bl3WKujD6h8AQuB1k67uUSLI0lLLjlTCdISjtCgATIQbFGRAQHmoELtEsiVZf5KsyUFl5CW4yJUc6VU6KKkANigcJKsP3EKiVNCsqW5qM1I5JZfKUKJlA4w6VC6EJOYSokjs6DhB34aq07brpC7MQVyvCjovXgfmrqAcoUAXclMyrNmQl0ILJhAXaqnElVsFahZ1QzqpnCE6nQpSKgRdohznyVFSPMIUpA7mjlA7WVEpc1xhpbMPgVywqEaQF1fGLf4G32rkd3KExIy8kIT+NCh0CDODUB10Re4en33PFxPQxYH/vqw+ti+uhsF8ifc8dOhbD/wBdWP1sX12NguzX4ck92l4q0w168T+kQxx/xB/iFX7V7X8W/kx68T+kb+cDiH/Eav2rLb4Wx8tADpp5/arkoW7e8q5WMQ1WJKNpIKpqKVaIHf4RX6zDLdxOvNbAETPJabADmw2iFtwIEK1BhIJ0RUzDtfBLaiadUDg4HmrS2ntBMQECEQIhLRDZA6mRBVuPggZsUUqQbSU0OA3S2nRWTooHH452cUqgbFYbSdFmY7+U3LEB0UUGsOZNBlqx2Oh3uTabpaVHEbzhrS+PsXWyFyXDn8e9y6tWiKDWJjSJSmbBGNygdMlMZslDdNadEBDdMY4SgG6je8EDmprXArHzJlIygewgEpw1WO3vJ9Pf3IDA7MIms81UomIGs0TQQAk8wjcivE1u6dTcAUpuyJu6LHomIfmhExWiLD2uAhGN0nmE8bKeINpEpgO0JI3Tqe/uTiifBzXatTZCS3cJicWNmjUIxsgZsEaslqsaEvpLCESVnYz3qS1w7xUpZbBAHIrX8V8X2HAeAXWM4g9lO3tY0eYzE7D4rZU82ZuWAfNfDXpjdL44o4lfwxYVXnDrEw40yfwlQ9oA+8oh+c9NnTVivStj9WrUr1KeHB5db209mPFyy+g30dMf6ZsXaKNI22GMP4a8qSGgf1UPo8dCVz0zcY29kGObh9F4rXtcbBg+avUPg/g3D+D8CtcGwa2FC0oNDYa0SfaVxb+ojXFQ7+n08u+TmuiboV4e6J8JpWGC2zXXAA626qa1KpiD7F+wWmHNsLellZLqpiSZI8kGE4Y35TTBA11ELfXlJou6FIcjK8LLltnlL0YrDw03FdJtpYW9ICCTK4m9MVWjmu144qfhaDPBcVf/AMZZ7lnPZ14x2suyo5TUHIrOpN6t7RyQtYG7K80OAXPk0ju5rG7IMxfrQNDzWhxO3ay/LwM3ZXQcUVurLXc4WmdRdWNOodnaLnmW0eGLa2XVU3ubqx+/ktPWwptKs9wboSutsbcMp1aTtydEt+GipUgqYkl+bYrgXWgvaDIXK31vVtZJmF+1X/D76WYFvJchivD3Wh4y7LWIVfl9xehrCdvatLXuSX52Oyn7V2eMcNHXKIMbLjMQsbi0cQ5vZlaREElNxWrQfLSS48/BNbxZWYIcZjmtVWr5ZDhC01xUoEuzVC33q8YRLGc5h+h4dxu4UnUaj8wOxlJfxTWpVSadQgTpqvzKvc9QZZVNT2IW49UYQDOnip4f4R8x+64Rxw66tjTr1ocNAtvh3GJpCDULoMgL8GseJWNcMxMrosPxkPZna4g+1Z5av2tGyH7seLTdUmPaJqBb7DuNaZY1lZskDkvwS04gq03NAeYW9sOKsh7ZlYTjMNYmJfvlrxJa3fZa7KfMrLFw07PBX43b4wx0Opkg+1bK04subSIJcPNZTMw04xL9TdcZeaD5X/WlcNR4xFaMz8pPJZ1PF+tEipKrylPCHYU7lrXB2YSFpcacKl8ajTMjcLWjEnSId9aL5Z1lVuZUmZleMadBUxEVcBude21kQuNZmIOnJbO4q1GWVV1LVjtSFzwxkh5ztgAK090xjTsMFrOZglySYIaYXNYNffJ61eo8wS0j60+2x+2bhVWmXw9y5e5xilZMLQZL9ApiETPdeJYr8kF1XcC6QSB4rF6Ma7rfDalzcz1lxVLoPLRaO6xR9d9RrxNLnPgtK/pJssIs7m4oEGlZyXN5LfHXMs8s4h+p9KnSTacGcK1Osr/hnNy0qfN0r5bt+J7jGa9Wr13UUajs9xVfvHgPcue4046vePsUN/eOc2kzRtGdFpzWeKRYScjvmtOy9XVpj9uLLbP6dRi3GhfXFDD2up2VMw0nd3muZvatS7rvr1XGpVd9nghpjK0CZA2HgiXTjrxx8MZzmShTA0iGRMHxV0zTY7uo3agoMivE0zmLNfeFvdSKlR9UZidSi6h1TamU6lhdWoBpCm4VuWPbNDKmZ+pWbQt33lcF5ysGsJtHBixwc8+5bKnRyjQQ3xWWWUJjv5QEMGVuwCFjTUf2tAmZEbGLnmWtexghjdkDjmHmUzLmV9U0HU7JFk0CjSdnBI08VmtbDtNlhjEaVI5d05mJ03aCFtGMyrcMkbobk5maK2PFXUKq2yiI71K8xFXCqwz0mTuEVzramPBU78WENw6LchWiLm2WTWkB2UHxXSNYPkuU91zIXMtMlvtXUNIFs0nwXRTGnN4eC2ldsO7HHRZtIghpJR07Zrbu8YNM8FKtQAztfNKrlC0djw0DcGfELkukrAm4rgbqrRmrUNjGsLr0i7pC4ta1NzQWuaQU1ZVknZhGePd+J9FvFDuDONcKxdmZptawe9wOhb5r1Qw7EG4vhtpfU/xdemHgjzAXkveWptccuLVhyg1C0Bej/o2cTVuJeiLCq9w/NUY3J7gF7EzMxDxMvyp+m1BDZ5LHOqdUdLAsSo/Kq8VuKPIlLkGZOityVy96os5ziU9tg5haQ6TK3PEzouWrSvdMpQq10vKR/rLrxsT5LkLf+M0/7S7Afi/cgpxCW4jVE5KcdECqh8EoE5tU07JZ3QWTokuTJS3IBkIHu3VoHc0Cy+FC+ULt1Xigw8VBOH1BG8rhiIj2rvMT/iL/AGFcI/l/aSgMhLcdSrQPUUI7ZKLhJ1TH91I+clCjpJQ5x4onnslJSgBMIA7tnwVuQKwjoB0VEiFR3VHZRQB5GqAuA5q3c0p6ihbnBLLtFHbIT3UobvhJ38NdJ+ausOy5LhJs3rz/AFV1bXawo4im6SgfuicYSXPTiCS3uTfmFJd3UAFx80VN3a18EKsbqaBOO6AujxRE6Jb0oDmKIPEaoFEoaLjFwNkz2rjnaLrOMnRZs9q5HNKzkXJQjV2iuVVPvIinqB9zx16FcP8A1tYfWxfXbdgvkT7nf/MpYfr632sX123ZdevwwaTi38mPXib0kfzgcRf4hV+1e2HFZ/0U9eJvSM7/AKf8Q/4jV+1V2Qvi0DdveVaXnRtMhYxHZqY3ZQ7IZhE0gq0DuOF/yS32rdrQ8Mktwpmq3cygNW3dLlW06oGgwQjzpIOqJA5iMbpIJATGu0HigbzCLkltdKIFA1qJKBIRNJO6DlOIvyk5YLNgsziEziTlg0yYGqDIA2RlstSmkprToUG74YdF4R5LrVx3DJP3w9y7FBTU9iU0CUwGCgb84JjUtp11TMwACBrEUJbXIpQMamt3SwWogdVMRYa7ZNo91J5JtM9kKaDhumMSm8k1iqryNbuiG5Smk+Ka3dW4nI0GE1pkLHIMhMbmCniscnUt0hoPNPo7qYikTNDPeTxsktElOGysjkNm5TRskN0Kc0oiZuDGJtPvJbEwabIzo1qaNilM5JiLNRi/eb7Fgt5CJn/NZ2NaOZHgtaCd9yBoPFKHN9LvGbOCOj/F8VcA2oKRbT13MLy/rvr41jFarldUr3NXO1o1Jc46favtD01+KXWvDmE4JTrim6tVL61MH5safWF87+jlwWeN+ljArF2UtZWbcOBGkUzJH/pUZTwxmZTjjOWURD0A9FrosodGnRdY56eTE8RZ11ckaiR/7r9+wG2J/CVRDQNCVo6DWUm0KLGhtJjBTa0bADYLqbYhtq1nkvlNuU7Nj6XHCMNcM/BqefES/kNAs1resxgH83VK4dbL3k7BOt3D5fWqcg0ra+1QwnvLmeK6vynFHgcguTv25bij7V0mIuFW8r1NzMSuexL+N0x4LnnvNOuJ44sHGLp1u+g4d15AWwA7PuWr4nbltbUjYVWhbRhDqbT4hc2UtMXKcaOLadGPFFa0g7AbV43zfuV8bMz2tMN707rJoUOpwe3pgSdDC5buadFdrFTtJuqT/ELOuMPLmipGgTbOj1r6ca5RqPBbr5H1lDLk7J/rLTHGZVmo8y09tRFzaQVrcQwClWaQ0drxW6saDqWZjhpyATH0g8QA4HxhbKTlEft+b4twfVyEtaHrjMV4ZYA5tWllMbkL9jxii6nTa8VMpBjVY2IYbTubdvYY9xGpKzvumJiXzjinBdN+tOPZC5HE+ESwOD6RI8YX01d8JUHN1imT4BczivCDqbjNMPp+MLSNnFE4cnzVc8NU2mIPwWDW4VfqWNML6Bu+A6VbtBvVnwIWmuuB67KvZALfJaxtU+S/DHYDXomHMdB5wqZb3FB/YJIHJftNXhZzAW1qJa3xhae74MpOOZkASrfNiURrr9Pz+0xWvRLWPaY5ldJh/XXDA5jw7yKu84cqWj3EMzMQ2VNrXZabjTqLOZiVuLd2N/UpOh9JxPit3QxRzoBWNY0jVpS4R7ll07NjgI0KxnFrjNM1lwXwQYWVTuHtAIeQVgU7JzCO1IWSym8atWOVQ2ibbKlit5bwXDrGjmtjRxnr275XLTW7qjyG5YB3WeMKBaHAwfFZcoaU3Vri3VGDGV3mmVqFjdEkuAqHUrirj5RSqlufsjkk3WI3Vrb56fadC0iLQ7CvY2dGk576jco5SuGxWvRfXc9rxlbsCVzmIcV4nXJpua5usaLWYjUuBaVa1UkBrZW+vXNsNmVHcVcR0MPwevD2l7gQACvxzHsQe+woYe10meurEHc7wlYtf1sRu6maq40Q7stJ0CwyxpcXOMuJmSva14REd3mZ5TMsZtFObThMFM+aNtF7iMoXREQzssgN0jVE1jnfNJWwo2DWQ6q4zyCy2spnRgyrPLKiO7V08OfUgnQeCy6OFimZOyzm0RvJT5AZqJ9iziZlM1DGZRR5MpTDVY3WfhoFgX2NWlm0ur3NOmB4GVGOvPJTLPHFmZ1RqADn7lyV50j4XbTkeaxH5oXOX/SpVqEi3pBg8SuvDpsp8ued+P6fpjapbq4EHlJhIuMbtbU/hrqnS/tuX4vf8aYlfuOauWg8mrT3F9WuXTUquefMrpjpI/bCeprtD9mxLpJwmypEMrGtU8lyOI9KteqSLell8HFfnxJdvqoumNGEfpzTvzl0tTjrFKlQuFctJ5LfcJ8d1qt4y2vTma/QO81+eJ9tVNvWZUaYLXAgrSdWFdoI3ZX3fSVo/qwAO00iWlZtQTSBHeWk4Zvhe4FaVc2ckQVuaJJC8TbHHJ7erLlijmaNR3TP4IfaqcTAR3ILrT3qmMoyalwhw9q6O1Ga2Z7Fz90wsc0cyJW7w+oX2rYO2i3iWRppiVK1k0Wb6zdwiqHSOazLennw+u3lGyie60Q0jVKmwb4lWwaFA90k/wBUbrKO2S8+H4V0i25sOKapBIc8zPlsvrD0FsdrO4f4hw2tWz0rWrT6lp8CHT9gXzR0xWnU39G4GjnjLPiv1f0HcdycbYnhbnnLXtzVA8cv/wCq9zCYnB4eccc32/mzuk+5Ad1e+TyGqWSc26k5KSKve96cZbzSyQXgnYbrPicnK4//AB5y1Dt1scWq9bf1DMidFramj1ByC05azD5rs2OzUm/2VxJdFVnhK7Gg7NQpkHkpiLOSn7JTtk12yU4aKeJyJduqOyJwSzOuqcTkE7qkJJndVr4lRxOSJL++Uxz4SXmdVVZDslndTMfFUUVsmu3NQqDxC4Quh9Rv9YrvHkwR5Lhr2n1F1VB0BJQ5MV6BW8lUNkTE2p26W/YI3pRJKJUTASnPTHd0pD0Apb0w7JT9kAtUfsqQvdAQLfsUpMJBBS36IAVOMiFaEwHE8oQdDwdTy1Kz/DRdIwR71pOFaWSze8/OMrdOJBQUd1UKE80Ob2IIhfsqzqTKigCisiEAdBUinIVHOlVIQWqdsqlA5x8eaDneMHAW9PxlckCST4LpeMqoL2M8OS5qYBHms5ixHd0qD8a1VPiikdYEoeoX3O/+ZSw/X1vtYvrtuy+Q/uduvQnYfr632sX14Nl1a/DnaTips4Y8LxH6ST/1g8SeWIVD9a9uOKzGGvK8Qukl2bpD4kjniFQfWoz7r4tDOu+yIVMu2qSCSSjDSso8NTusJGqsOI2SiYaUyls0n5yDvsAblwml4luZbVrzlCwcOpdVY02cw2FmjUBAYeSra7VAArzZUDA7VHmSg6UWbyRFwaHaKB5lCHSoBrupqUnMcW6JrXJEwmMfPIpUouDQZKNm8JQdqmMdrKFw5LHSPvjU8lhtTMWq58QqnzS2nQFC4OYJTAYBSmO0R5kqS4brhkRiE+S7DMuO4YdOIERsF1+ZKkuBtcmDdKBgpoMJUpH84I+SVnk7JjTISpRcGUtYTkqmITJ8kqS4NDdETYHNAH+RU1KtEFwe05k1ugCx6RhOmQIVp8ImYo9rkYeQsdroITgZWdSoc1wKc0ysdjD4hPYIG61DhumtCSHapjHglF4mKNB5I2uLdkAHNEDKKzNmscnNckNEBMbJKIOG6cz9yQ0EFPZ+5AylqmpVFNQNZsEaBmwRoNTjfeZ7FrqRio32jb2rY433qfmIWuYcr5/N1Pu1UwPgH0v8dbi/S3cUw8uZQtmtyzoHSV+l+gFwxa3fFGKYu4Zn2zAym88pbr9ZK+fOm68diXS1xC55J/hjgJ5CBovsb0C8Eo2nR7dYg1ozXFaD46Ohc3V5cdMuzpMeWyLfWVu05qU7yupp6NB8lzbRmrUANA7xXRU6gc0QI0Xymub7ve2RU1+m94fMMqnn/wCyWyr1Ntcv5nTVVgdVradaSBAlY2IVsuHGNC92i64mIc1Tbn6ur3azJlaW+Z1l23yW4g6yeS11RodcyVh/utvPhquK6cWFOPm1Gn4LLtnA2lNx5pXFTP8ARc/1ggLyzDLU+Oi5cobYAxexbdNa0iYMrHxN7aVsGt7LWgAnwW2uKWYMPzoAXCdKuJuw3Bn9V3tTof6pWeGN5w3iaiX4704+l1a9HF0/B8BpU7zFKTZdUfJa32wvnbF/TV4+xCqX07/5KD82iGx9a/IOk27fc8WYlcEuPX1C6d9lx2c//Avs9PTaowi4fNb+onn2l9HYT6afH+G1Mzrllx5VCurwv7oJxVZ1m/LMOta7fnEF3+a+Rc6gPNbT0umf9rm+oyfdb/T4wzFrZgvcLfScNzTa4rq+H/Tb4IxDqqV0K9rpq5zHALzqzGI5IhUgRGviNFhl0WmfENI6rKHqXS9Jvo5xWlkbjlKhI3qvDY9q3Nh0o8HY9SDbXiPD6vtrtXk4KpG31ptviVxamaVWoz+y4hYZem65/box67KHsLYjDcVt81KtQuWnZ1N4d9iwMc4dfZ0RXoUnPa3eG6Lyqw/pM4hw2mGW+MYlQaNm07pzQuuwH0keOMFpdXTxyrVZyF041D7yd1yZ+lx+pdOHqHu9LLTCKeI2THuoh5I1BGy0eKcE2lZxyg0Hb9lfGfCPpvca4E8NvHUL+j4UmhnuX6NhXp+Wl1VbSxTAn0WO71ZuU/YuTL07OO0Q6sevwme79exTg+rRaZp9ZSGxa1cZjHBxpONaizL4recO+lL0f8SvbSbiAtHO3FcOA+xdrRGGcUUBc4Vd0L2i4x+CeCfhuuPLpturzDrjqNWzxL8qwjNRrmjXEO5TsVvm2Qd2g2J5Bb7GuF2VbQODQyrTM6DUpWGWprUGSII0MrmymY8toiJ8NQ6xqPgMBJ8AttZYHWhksJneV0GFYcWVw/ICPqXQ0aLXkEtAPsXNlLbGIc9T4bY2mCWlrki4szR7OUkDwXb2uHvvACYABhG7A2tcS5oMeIUREz3WuH5Be2n4Uk/WqoYJVvIbTbmBMHwX6biHDNvWIJpAT5LEbhzMNov6tkBrTCtjlUqx38Pyy94ZqtqfimkSdQuT4vwiq3D7inqHZNAv1/B7GpiGG1ajyQ41THsWi4x4Yd8m60az2SPcV0686yZbMbfIjMOebiq2JDXGQkmkHHb5pK663sRb4ljTniW03GAPeuabTjTnJEr2sMuzzM8akDWSsil+CbMKmU4ErUY9ijrOkS0wGDVbRE5TTnyy4wzq2J06DjmdmfyatZdcU06J7VVlLyO6/M8T4nubyu5zHuYNgQdVqa1zUrGaj3PPiSvSw6aKuXn5dTN9n6hd9I1va6B5q+xaa76UbpziKFPK32rgy4kahUSCNtV0Y6MIYZbspb6+4zxW/aWvunNYd2t0Wnq3TqpJe9x9riUiVFtGGMeGM5TPkTnzzQzpCuR4KpHgrdlEBhRTRRQIooogiuZGvuVKw0yEH7H0UYo2vhFa2nNUpnQFd3RqScvNfjvRXf8AUY3VoDTrW78tF+xUmZXjxK8fqMKyez0+Uzj2ZBbMBZLmA2xHhqsfmFlAZqLh4rixh1ZQwb6n+DY+NxCPAi4te3mCnXVKbMcyCsfCn9RfOafnN0W7Fs61NwIMbLYYe6KVVniFjVAXNJ5J2Hdlzydiptpj4aN5NOtUYRoEJIdTdOkp2KANvXwIlYZqRTd7YWf7J8PzjpkpF1rZVvB0eS2Xoj4gbDpfszIHWUnUvbJAVdLFCeHaVQiclQFc56P98MO6VsCql0NdcNaR7SF7GmbweNuisnpuRD3jk1xA89Alkao6rwahI2Jzf/PgludC0ZAqOkLFuH9VTe4eCyCZWDih6uxqunyQclXqF1xUd5pD9TKM6nzS3vgrOYmwh+rxygrrMNqipaU3e5cjUM7Lo+HyTYFs9oFWgbN4HikPMI3kgJTjLVYATKBwhETCBz9ECzuhc6FC6Chc6UAualxpCNzvJBm8llUtLgLmwglG93kl80ZyB5iVyHElHJeSO6dQuufzWh4ot89q2s2OzuOZShzB1CkQEIfI2Vl4iEqUwFxndKcY2RPclF2qVK9wpzzslvRO8UD3KEqdt7kt0Qic5LdJG6AHnLslVDmb70bh5pbnQIQLJgoXuRHUoHoKzJdQktMbkwiOidZUflF5RaPGSg7LB6PyfD6LeeXmswmdVIDQA0QAIQlyIuAucdkKsqkSXHmiBgKlRdCCPeQUsmVZdmKpTQW7kplRFpMKiYQA55agFSXRpqUThKURDj5KJHH8WVQ7Ecs6NWkLwSSszHaprYnWPKVrgSTGirQaXiFQM1AluBAOyEPio1KHqZ9zr/mTsP19b7WL68bsvkH7nU4HoRw8/wDf1vtYvr5uy6cPDnaPiz8l1F4hdIx/6wuIv8Rq/avb3iz8l1F4gdI/84XEf+I1ftVcl8fLQNP2lGHCN0pmx9pRLJqZnA5rLsKXym/t2DUErAXQ8I2me7NV+op6hB2IaWU2tATg7SEllTMmDdA1h8VZ1QjZQmERPgxuiuQlA6hGjM1mqLLJmUNLuogdFq1Fl1BlMzwISxurJ0Us58jDiUQdAd5boGGGoLp/V0ap8lnkhyVwRUuarvEpbX6aFAKmao5WxMQ+m7QymMMlKadUeaGrQbzhnTEHnyXW5vauQ4adN/7l16Bw3TJCQx6aDIRqNpkpkwAkZoKY0yEZz5ZFN0EJwcCsdqaw6og8DRWCgDkTTqgYzdNBgBJLoIRsObQIGjcJzTqsOrdULRwFV8OKjMVtPpQgz2kprZBlYLcQtfpgmNxC1n8cEGeHE8kTHEHVYYxC1j8cETMTtWGetBQbFr/NMY4SsBuK2p060JrMSs/pgg2I2TGDRa/76W/0oTKeJWzv6ZBsWmdQnMGnuWvbfWrW/jk9mIWuX8cEGbS0TZlYLMQtcp/DBGzELX6YIM9hCPMJidVhMxG3+lCZ98rYuaOsEoMPG+/T8lrK0stbp/5tJzvqWfidZlZwLHZgFgX7smF4g7wtqh/9JSPI8uelCuK3SJjdaZBu3mfcF98+hLaGh0LWLy2DUuHe8ZyvPjjh/X8YYq487p/7l6TeipYCy6GMFa3SXZv/AFrh6/8Aqd/R/wBj92b/AB61YNxuFvM2UGFz9F/+l6HsW+aeyvlsJqHv5xZ1nVeG1QTlBCO7uOsp02zsNkuns72JdfdvsW8ZXDLjTFdpMrXlpNYkDTxWwq90rCbsUQ1vFZy4VB0lwWJfONPC7KdJITuLnTZMb/XCRjfZtMPZ4kLHJti2rzIYR4BfkXTtemzwHEKxMClTJE+fZ/ev180yCCNSANPcvmz0oOJ7dmDX9l1mWu8NbA/tBRr/ADhbOaxl5+cc1s+MVhOrCR7QTK5mQt5xg8uxis13eaYlaFfb6vwh8hsm8pRWDoqUWrMUhSQhUQFIUkIVEBSEPNRRATXwi6zXQwlqKKTcnMrvY4ZHFp8Wr9A6J+k3HeAeKbC8sbysaYrtDrcuLg7XwX500wQv130aeDK3G/SfhNmaIqUKFZteqCNxKx2xjwm2uqcpzinpLTs/l1ha3D2QazASPaFiW/D7KWrRudlvXXlH5TStaIltIRC2NvZur1BlbAlfCbYvZL7HCa1wxMJwJrozDK3mStjcYVRtaXZbm13W7pUhRY1uUTGqViEfJxIjtLPjCeUsrAMBbXLJEMdqtpccHziVODmoHeE7CXinbUQNyFt7i9hjAO8u/DDHi5Jzy5Pz/jaypWN5TZRAAXH3gBY4HXeSux47qZ6tF55rj7lssd/ZXnbMOOT0tPhpMIpinaVKbNg86KsbtxVsntdCPDOwKo/rJmLy2ykcyBqqxNTEpy8PkfEcNfbvx6rBh9YgecErg9nwfzl+ucQPy2WKtJEms/7Svyioz8L/AOZe5py5YvM2+RtZ2SuS4rtjWpXDG7uErrx3StBjDAajnHu7Fejr/JwZ+H4pWYaTy12hGiCVt+JrH5Lf1CO64yFpuS92PDw8vKydFSiiKoooogiiiiCKKKIIooogiMaCfBAmMaX6BpceQCmB0fAFU0eJrYnSZC/e6MFrTzhfk3RrwjcPuxiNwzJSZqJX6zaVaVaq9oPdC8nq8u72Ok8HDUrLpmWRzWNGVPtzIBXDi7sjHMzUH8yBMLXvGS6t6o0B0Pktoxhc4+BELBuKJqW7su9N0rZzy2zzNMAblMstCQVhUnudbtPPKsfC8Xa99Vh3aVWV8V4qyLwytZc9il71s8SqddWkLWXbf4IXHcOUJlz3SZRFThCuSO6My/KOjyq6z45wGs05S27pyfDVfr/HjOu4KvT/AN3K/F+FavU8SYbU/Nu6X2r1en/B5HUfk9WrN3X4faVPnOpNd9qupokYHcNueHcLqt3NuwH606tutnOCQtNxFWLLYMB7xmFuHbe5czxDXzXLafgEGomXabJFTvJrDqlVO8gS5bjh2tDX03bjktO7QLKweuWXjB+fog6eoRCWe6iq7IPmIFu2S3c0xx0SnHdApyFE4oZQC5KNQgwmuKx3d4oI52YoXGFPnBU/crKfIUTJWLeUflNs6m7nyWS4xKS96tiODu6TqNYsgg+CU4wea3nEGHkkV2aLRnQwrgS4c0smSiedUt5gKJ8EeUc4AbpTnA81T3SgWTUL3FA5+iN/NJfzQU50pZMlFzKD5yCnOACS5xKN+yBALnEmOa6DhWxOZ9Z7fYtJb2r7utTp0hInUrtbe3baW9OkzeNUVyZTnyAeZSyT5q9tDuFHIpHkIOvNGgJgIc6NV5x4oXOGqFU7ZAGaNlWeOanIoHHdax4BdaPFC58pZ7ytUyFyUmvUDKNVxMEBMzLV4/cfJsPqP8dFUcNcV+uuqzyZBdoUknXRA52U+3VVnQMzEqoJqAjVDnV039pB6l/c6BPQdh/6+t9rF9gDZfIH3Ob+Y7D/ANfW+1i+v27Lpjw52k4q/JVVeH/SN/OFxF/iNX7V7gcVfkqqvDzpIJHSFxF/iNX7Vnkvi0A5+0q27oWbe8q+RWSZ8jDS8hrdzou7wTD/AJHZ0570SVzPD2GuursVHj8GzWDzXbDu+6FpigxveToCxwUQqGd1YPaEbRql03Ago58EBQjYlEwFbH+agPhW3dLa+UQPaUhyiEOjdGwglA1gmBssLHKzqOHughZciNFo+Ja4baspzq46oOebzThslAaIgT4oHM3ThsfYkNRhx11QbzhkxfSuuzrj+Gz/AA73LrGau1QND+0slusLGY0J7dIQMcNk5ndCSNYTQYAQMG6JAHAhXKDIpbFGN0pjoCcCIQGETN0DTKJu6IlpOI9a1L2rXMYtjxF+Ope1YDSUVMa1vimt0iEmm2N05vKEXOHJMbsljkmN2QNAkJjGJbU1pKKyyG7Jo3SmbIwe0hBxAJ1TGMa7mkgSRKaweCLHikITaTEtmwndOYSEBMaPBOaqYdERQOp95TGX9Xw9ijv/AAlX/gKOi0FYnE9TquEcZfzFpV/4CojyrLyu4kfn4oxB351w77QvUT0eKQt+iThwZe9TH/EvLbF3dbxHdOGoNc/aF6t9Cdv8m6L+F2EQOqbp9a831L+p6np/9j9Ipv8A9KN/VrLqX5F/ToDmJWAPymSNg2Es1SceoeORfLf7nvYuqt6ud8lVcukpFF5DvDVHWdPtXRipPliVuaVT7pTKhkoAI2Wg0PFANStZUW7OdKvGmht7hrD2gDEJ2IZbjGLSmBOVLxLt47asaJyiSPBY5NWfdP8Ak9B7idB9S+QPSY4Zq3uIHE2glrTqvrnHyWWLiwTmOy4bpH6KKvGPBlethzm1auTVhE6q+mcYziZV2ReFPKTjuiKWPVdIJAK5wke1fqHTPwNi/DfENUXllVYxogvDCB8V+ZilLssH3CV9lqzjLCKfKbdcxlJQ3UO6KIQwt6/bnRRSCpEKBFFFEEUUUQRRRQCSgNsezzX2b6CvDjcOwzG+KKlJudreqpOcNyNV8e4ZZPvbqlSpszve4Na3xK9KOjHhFnAHQvg9kafVXVxTp1arW6S5zRmK8/rdsYa5h6PRYcs7fpfBNF17Tr3znF9SqefJd7Y0DRAndc/wFbfJ+HLbSS7ddPSMNAOhXxsd5mX00+x+WZ9i1+OVC2nSaOZWe1xc7KNCea1GM1s102mDJaFM+EOqwioatjSd4aLMfusXA25MOYCNDqn1H9lx5rsw/BzT+Tk+Nf6H2rka27vYup4tcarKJmVytaSPaF5ez8npafDV2W7/AGqsWbmtXe0K7fsV6g5Siv8At2zhzVf21/T5n4+tjaOxJp+c+frK/LH/ADfav17pbqMbf3jWHQNbIHjqvx0vzNGvNezp/F5G38lv3WoxRs5itvvusDEGZjC9DX5cGePJwXFmF/K7E1WCalP7FwL1+wVbYvc6m7uv7Oq/MeIMOOGYjVokaA6L2tOfanmbddd2rUVkaKl0ORFFFEEUUiVIKCIm6oYRsaS6AJKnt+0xf6VCk+QK6LhzgbFeJK7WWtq7Kd6lQQ0L9i4b6CbKythVvSbivzYdgVjnvww8t8NGefh+JYNwtiGNvAt7d2UnvkQAv07h7ottsMDK9/lq1Y7u8Fdz97WYVV+T06ApNb3Wgck2Q86NMcyuDPqb8O/DpajuwXsaygKVCm1rAI0Wte6pY3IeRC6AUhHWZDkmAY5pOKYe2taF47y4s8uTqwx4m29XraLS3ULLod9afBaxyGnMELa0Cc+6x/3Ncma3mhOocPEQpTdoZRGOS6JYR5Kou6qnl5hc/Vqus8Wjam8ySugdo6Vo8caD2gNfFUmabM/rM6x77+Ku9qXZ1s9EEmSnXYBt3KszY1PEozcI3Y/7kr8Dwyv8lxWhUmMlUOX0FilPr+GqzSJmmZXzs5v4V5G4JM+9ev034vH6r8nql0eXRveAcDrzIdbMH2rfPXHdDr83RTwySZJt2z8F2D3BdOTiIrP6ui93gFxeIP8AlFdzxyK6bGbr5NaTPe0hcq89kxzULluM6pLt0yIS3boFOMKqT+ruA5W7VCWglFZdbRq9dRpv8QqIhsLDwe4Feyaye01ZjjmEhCC3bJLk52yS5Fin7oUT90txIQLe5yEaqGoSoCI1QWN0qruUT3RslFxO5UBbkp6ZU2SzqpVkquwXFN1MtGoXG4tY1MOqOyN7DjquzyCZjVY17a07yk5lSAOSIcEDIKH5yzcRwurYvMSaZ1B8FgZ9P3qALxughMLhEpD3eCldIQudCklBV2QC5yXMlU/QJRJB0QOI02Sm0+sJpsaS4plMuqEBgJdyC6PBsGbSi4rCX/mlAfDuFCxpda7R7uS25ABVdkclRfqoEduqUzAoXu00QU8IICFzj4qs/mpFwqcNFMwS3uPIoBduqhDmUzexAUKs+RVnS3uCA8+dcrxpdQynQbudV0YdkbJ5CSvz/HsQ+V4m8g90wCq5LY+WCYJVOQh0kqOKzXQ7KN/GBDKtjgXyg9Ufucn8xuH/AK+t9rF9gDZfH/3OT+Y3D/19b7WL7AGy6cXO0nFX5Kqrw66SXf8AWHxGP/3Gr9q9xOKj/oyqPrXhr0kEnpG4kM6ffKr9qrlCbaNtQgawBJWdh+H1cRrZGiGgSXBXhuB1MQcHOBbTnmuwsLCnZMFNmkDdUiIXiYZFpbU7O3ZTZvEErKzwISmtgQDqrynxUon/AAcHqtzKVJRtdopD2PIBRioQscORtJRBpqEiNETUrMmNciLPZHijBEpLZCITuhbI0KgOU6apQcjaJO6FnNJK5PHrvr7trZHYPJdNXq9TavqzsFwrnGvcVahOs80LPa+UUpDQfFMDo0Qs5tRMYQ5Y+pITGEt3Qt0HDUG/d5BdY3smVx/C7pxF3sXYIWczZNGkJDHJodKFmtcSjJkJTTBTB2kLMZ4poEpQMBMa5CxsTmnQLHY5ZDGyAdEINZsimChaYVzJUJlpeIj+Go+1YDVncRa1qPtWC1SqbvsmM2CTSd4p4KJs4ckxuySH7aJzDIQs1uyazZKbsms2RDIZsjHeS2uTAJKhMGN5J9IwUkCCExhhSk9o1lOo9owlMEiU2j2TKItkMROQsKI6lC2RSOVs+xanjy4+T8DY+7820qj/ANBW1YdCPASue6UHR0b8TP2i0f8AW0qI8oeXj6gq4y8/nVz9oXrh0WUcnR3w2zaLdh+oLyLtwDilPxNWf/UF6+9HrRR4IwEcha0xp/YBXleqTWuHr+nf2S6ehVm8cecLBNyRxNSYDs1NoPy3LneS17Tn4qY7aGc18xPl7+MeXaUHl0F2ibUJAWodiAFw2g0y8bwtk6oXEA+C3wZyWTmMqlZEAoC+A4xstlWrw6iLrH6tcE5aUAe9LtHfKOKa7iOwxpAWVgtM0qdxU2z9oH2LDwMF1W8uDzfofJYZTDWD8RfnoZCY3+1YeAcQvwCq6k6X27zqCShxC4/CuIBIOwSqOGOvDMQN9VzRnUtJiKM4q6O+HukW2qNq21Cq941bVAIPtXzB0m+hVg19cVK9lTqYbVkw6hDW/Yvqe2wC9ovLrd8HlqZWUcQxCz/BXtr8pp+BbK9PT1WePiXFnowy/Ty3459Frizhl7qlraVMRoZoiiyXgea/IsTwS+wS5qW97a1betTMOY9pEFeyN3w5gOOtJpluH3JdJa5m6/OuPOgrCsXtizEsIt722MxUpsE+1exr9Rvtk87b0H7iXlJ4KnCeexX2nxr6GmFXbalbh+9dbVtSLdwgSvn7jH0feLuEC91fC6t3TDoz0Gl2kHUrvw6nDPw83Pps8H5WWmJVLKubK4tqrqVWk6k9u7Kgyn4FI6sgahdmNT+3NMTHkCikK8pUCgJRBvmqAhMptDnidtVP6P2/VvRw4H9euk3CbEZ8lN3XVC2NIOi9D+PGMo0aNrTbBptawAHQQvnj7n/0f/gcW4lr04ALaVJ5Gp3mF9LX9h99eKrS1jMDVl0+Er5j1DPnlxh9B0WvjHJ3uHWX3swixpgEaarMBgzK2uI2zWWVMGJEAeS1FV2Sk4/mmF4v4xT1JnlNwyaDhIdOoMrmX1zcXtxWOga6Atpc3BoWNR8wTstOSKViHbFzxKynLvTWMX6Fhjz97qUcwiqgge1JwZ4dhtH2LMqAPEBehh+Diy/Jx/ElH+DUSNe1BXLV+yDzhd5i1v19nXYNXMdmXCXLSGmV5uzF36plpiMtZzuZS7qtFF2nI/Ym1BDitdidV1CjUcNTGyxx8xboqafO/SXZ1W32KvqE5XAEfWvyVhgAea/dukx1K/wW5vWGZ7JHMESF+D0QS/Ny1K97TH8Xk7I/l3ZAlJuKYcA7mnB0q6jZZC68JqXPMeznr5hBJGgjl4rnukPAzcYdb31JnaY3tkeC668o5m5dFl07Nt/h1WzqgObUblC7tedS49uFxL5+IjfmJCBbHHMPfh2I3Fu5pHVuIGnJa+IEyF6sTcW8jKKmkjRSJRZTtt7UdK3q1qgp02F7yYDWiSVNxHlWImfAGA7ASiYHOMRr4Qv0DhHoaxniF7H1qfySgd3PBlfsvCvQ3gXD7W1KtMXtwNCXiQubZ1GGDr19Plm/BuFujPGuKqzG0bZ9Ok4x1jhoPNfs/CXQFh2FhlbEXfKaw3ZPZX6vY2dKmadK3Y23ZsGtED3roKOFMoAOc4OJ8F5G7rrj+L19PRRj+TnbThajYWBFGlTo0W7NaITLG3p12gN7RG66e5oirbObljRc/hsUL5zMsSV5uXUc47u/HCMZrGGi4k4cfc1G1Ldn4QHUJV1gPyOkyu2mJY2XM5Fd6aGQlxEkrHr27HS147L9CFEbp8JnX+5cPaU6V5SqUBTbDm5hpsVojSD21GloGUwQugxC3dg+JEjSm49krUV2fwqqBpn1XRjkwyxclR/gWK9SdC9bylT6s7ysDF7Mm9o3IIDgdVsWGQD5LTGYtjkYBCIbqgJVxC3me1sY8kXNTqwSdlqcUPWW5e2CFtbtoe0g7FaN1Q/JqzDqOSxny2LwupmpuHNpWyuT/BX+QWmwM/hqwO3Jbet2qD2c4VRjVDnwKpPOmQvndozV67f7X2r6If2cFe3wavndhi5r+/7V7fS/i8jqfyemvQwC7om4bPMUAPqC69889AuS6F+x0TcNfqB9gXR4pcG2tXknU7ALpycLR4vcfKLgsmWDZao6EyU17iTM6pDwSSdFVr2VUdGyQXEo3mAlTyUs5nuBztkJqQrfokuB8UQz8Fuvk940T2X6GeS6R4A22XEsqGm7MDBBlddZXTbuzbVboBoQd0DHbJLgTsmOfrCU9xaNETZbg6dkp6Y5xSnuQsuELhCJA90IWEu01Sy4BW6SlEGULW/UFJc6EZkJb0QrMgeAdxKsuhC50hBjV6TagyPbmaRv4LncT4dc0mpRdInurpXyecBKkN5IOCr29WjmD2Eeaxu7zA9q/Qa9GlV71MEc1h1MGtK+9MD3Im3EuqAc0DnhwXYu4as/ApXq9Y03SaeZC3Hu7UBoJPgsyzwG5vIdlLGeJXXUMNtKJmnQaPanE5TPLwCJhrLHB6Vi0TDn+JWcWyFZfJ2CouhESCPNA4alF1nkhc8ERGqEKVEwqboDKpzkWU8SEtE6oIIhBmQVmVOdooTCW8oKcSTpqqGadQhkjYqw480VlZ2QESrNQIesEx9aJhhYzeCxsalTTaBK/OqjusdmnWSZW+4uxA1boW7CerZv5rnM0DyUJNn2KnFLD5VOelQm5GTIVCGvASy+AqD81QJUFy9WPucLs3QZh/6+t9rF9hN2Xx39zg/mMw/9fW+1i+xG7LWGbR8WN/0W8cjuV4wcacO29Lj7iKtU7bjiFV0eGq9oOLPyXU9n71468e/y24g/vtT7VXIaRkNa1jA1gHIJrT7z4pDe85NBgKgZJCIOJSg+SmNUpsaIFJzKw/VExJ40KNpBSgZVgwUJNTGbJAdJT2nRFTgZCMFY7Xog/VA8bpgMCUphlG4hol2wQania8NvZMY09px2XMNfAkbndPxu8+U37hmljdgsVu3uQPY6UxrhKxqb9E1hkBBktMwmcgkB0QmNdIQb3hX8oO9i7KQuN4W/KDvYuwQMYQFYdqgB0RM3QPYZT2FYodBTqbpQOkJjUobprSgJqeyco3SGpofAhEwcw6ao2mSlMMgplMw5Ey03EJ/D0h5rAa4BbvEMKfiFRpBiOaxvVmr9IirXUyBKyQRCzmcP1fz04cPVI/GBBrW6lPYRlhZzOHn/AEifT4eqcqiDBaQUxrgFsW8P1I1er9X3fSBBhMcCJ5J7HAxqstuBuacvWLIZw+/6REwwZBITacc1nNwCo06PBTRgVQjV8ImWE0x7E1jgs1uA1B/SJzMCq/noqwGuTmFZzcCq/nhMbgL51qIMRhjN/ZK5fpaqin0Y8SGYBtiP/SV3VPAnAOmpyP2Lk+mbCTQ6KOJ3l2aLY/8ACVEeR5ZW2uKUY17Y/wCJevvAn8icD/utI/8A/MLyBtnZcSo/rG/8S9euA3/9CsC/udP/APGF5Pqn9cPW9O/sdDT/ABp9i1tsOt4kcRqAyJWc18vfHgtXh5cMd096+YynvD6KI7S3FCm4Y1UqHuDmt62r1gk6LU3tzQtMrnGHkwtkwiGR3S2VrjLLI2SUN32KL43IRNMJN6/sLbkoxbqt8jwRx7pcSAfal2wNjg9NsQ5wkrOr0G1qFOm8Sw6ha7E3nKGDYaLmz7N8YYTaLrq6bHdW/Zbim0AHlyWsw2jBzHxW4GuvkssZppNRFNhhJEhpJDuS6FlvTq0wHsa4+JC5rDSG3FMnxXVUarcgXbrmJ8OTNiXPB+HX1PW36sn57d1qq/AVShScLO7LgfmVtQuyZ+KCLmuqomPDlnLKJfh3EfAF5QDqvycg7lzFxF9ZXFGoaNeiCyNc/P6l9S1XEjJla8HWHCVpcY4Xw3GmObcUG5v6giFWeUeG2OV9sofGXGfQlwnxY2o+6w6nSqPEF9Juq/BONvQ5fTL62AXoyOM5KgmF6C450QVmhz8NrBzd8rtVxF/wje2Oand2lVkf0jNlrh1WzX5Z56Neby74q6JOJeEKj23mHVDRafxrWkhcbVo1KLstRhY7wIhesl5wvTvqWR9BlXSBTqsBzBfmfF/o08LcSOe+phwp1n69ZT0M+5epr6+/zefs6Dj+MvOWCDsszDbWpdVQGNLiHNgDxLgP3r6a4u9DS5szVq4TfOdBOWk9bP0ffRA4ixDj3D62N27KeF2lXr6jh8+NAD7zPuXdHV6uMzEuP6bOMofW/o+8Cjo66GMKtHN7bqYuHuIgkukx7l0HANE43xrd3QbNOgeyeUrL6Q8bpYbaUcJtCGBlPIWN8Bstz0YYOcH4dN3UGR9cyHFfKbM5z2TL6LDGdeEYt7iVUudk5Baa+cWsA5ErZ139bUcVq7kh1dk90CSuHZM23wxprMdqEtpW7NjBKwsdqdRaUGN8QYWRRf8AK8Tq1Xa02iAtTxFcEvAPuXLM1LqiOz9J4cqdZhVEzJhbR7hTGZ2g0ErS8JuzYTRPks/Gq/UWbj/WZ+5etrm8HnZx/JhV6gpYg5rtKdRupK5HiGy+R3EARTnQ8l0PFj2NsKd4x2VwZsFqH3rMcwbOR+EpjVcuyXVpmZ8uGuamXEMhPZJ0Wvxp4bVgDMIMj3LKxeWXlNw5HVYuMkGn1nnquTxNu6+z8CZV++WD8R2NXv0qjntB5auhfj1LMyjljUEg+S/XK7Dh3F2PUv6OtSa6Pe5flJpk1qxHdl32r29M/wAXj7fyU3kiykk6aK2MTDo0LoiWLCr0x7021cWFpG4KlZstCQKmVp0ldGMscnN9JfCL8St24jZ0iazR+Fa3mPFfm2G8L4ji1c0re2qVHjcBpX0PhbnVi0kjLGrSJldNYUKdtBpU6dN5+cGBdmPUTjFOLLp4zm34zwz0EX16GVcQrNo051pnvL9Z4Z6McF4dcw0LQ17iOy6oJXT2VjUvqjA1uZs6vGwXX2dnZ4d1dP8AjVyRt+auHb1ecu7T0mENRaYFUaA5x6lp3aBosxuDspvDGHMSuot8FfWBdVMTs3wTTaUsJaS5ofU2Erys985T3enjoxjw0jcEFGg6oB+EaJDUeG1flAc13ebyWzAdcdvbMtfdYa/D71tRmlN2pVLjPs6MdU3cNgy36wloE6LS4phhs69OuGkNnUrs7G1Y2mKjdSUWJWbbuyq0iwZ4zBdOvppl2fKiraRlq+tQp1G0y4ESCOa1+LWTqTOtILQN/JdHw5cZsPFF7e2wwn4hbsrUalJ7RqD8eS1+mpEaYyiX5txHhoxLDszR2mcwuessLbfYdcXQ1qURoPGF3tgabbO4oVhL6RLXe07LnsEtxYVcRtqmrX0y4BWjXMPP26uL87xOmPgse3eS0Dms/FqcPd7Vq6DstQhTGNPOyxZzXEaKOcUNN0uUqugrpjvDn/ZF04lpWjqu6oub4rc1nZjHitJiByXAWcx3pqThhy3tQDWVuHmWv9i0OH1MuKuHit210uqDyVMu00mCq2mEVjyDZPsXztOW5rzpv9q+iMVPU8NXdQfRkL5zdNW5eB3nEwva6Sf4vI6qO7086HHAdEvDRJ06gH6gsnGLp91XP5rVq+jiubLon4boj8abYSPDQJtR7u052pXVk4C380p5EK3PS3GQoC6hlKO6Y/mlO5oBeQSI1SnK5gFKe9ALzmHgtpgF6GVTbucAx3NalyT1nyeo2oDBB1QdxpsNYS6uwSMNuW3Vu1wMnmsipsgQdkp+6a5KfugGQlv1RIDugGClkapj3Qkuegp6U8hW58lLfugF2soHGAjlLqIAJlKdumJT3QghSy4A6FXnlL+cgj3FLdqAjegQUJAQEmSic6EsOlyJsJ5oHZuQRk6qSiC4KA7lF1iU9/aKJhHGEAPa12UdUPISqzk7hFgk6qTCEnVA96COcSqJ7IHNSVRRW1FwG6FzvBU/dCiAOPnose+uPkdi6qTEcynmJE7LkuK8V664bbU3Qzmi0NDc3LrqvUqO3OyS7bRRUqzNJU1RyF7oKB1RREg3d0qmfjAll+itr/wjVcerf3N8g9BmHx9PW+1i+xG7L45+5tfzF2H6+t9rF9is7oWqjS8Wfkup7P3rx04//lrj/wDfan2r2L4s/JdT2fvXjh0gOPrxxAJ0+W1PtVMhps0FMa7MEgmDqiY7XQqkB8ImpOY+KgeRzUh6sbpYJRDZEwcNlbd0oPg7pgchYxunN29yx3Og6I2OPipoo9iYHQEknTRW2SdVCDesLdRvssTHcSFnZFs9t+kLKDm02l7zDRrquKxvEzf3zoP4NuwQYrHB5zfOJ1T27e5YjCM8jcrIYTBQNans2CxWkpzXGN0GUOSZyWKx7iN05riRuiab/hT8on2LsR3lxfChP3xdryXZTqiBo6fJA0gqwddEGSzYpjd0hriOaYCfFA8bI2JDHEjdMYSiaZDUaS0lOaRzQ8DpuhOa6Qlta08kYEbIWczcJqQ0lMYSUQax8JrTKU1oyzCumTI1QZLU1uyTMJjSYRNHjuompTSU1qFHs2Tmu5LHYSmt5FDwcBBTqfNJBmE1hhCz6O6YN0mS0iNExpQo8bJlPdJaU1uhRDJPcPsP2LjOmn+abib+7H/hK7AO2B2Oi5LpeZ1/RfxJTAzTa1NPY0qI8jyetjGJMP8A3o/4l67dHQz8D4F/daf/AAheQ9A5cSbPKt/zBeuvRhVFbgPh5w2Nmz45V5fqkXrh63p39joqf453sWnpVW0Mde4mI1jxWy68NuHjbRc9c3VNmPNfUIygfFfK59ph9JEdm4Zh9xjGIfKqxy0GnstK62iAWtI2AiFzuHYm++q9XTpllFvMrorVwc2eQ0lXxljlBqCtTzNTTlhDm9i2ZhqOyW59i0FxVz1wPNbe8qFtE66LSUIqXBJ5Fc+c3NQ6sMZlt7ChD1laAmXQB4rXuxFts3TeFhVr+pdSA4gTsuvT0+WVTLpx0zM22z8Xp2lQBnacs+14nqt2prkhTOcElbjDwHva0fBexh02OML56IiO79As+KKbqLRVZkWxo4hQufxdUN9q4tzRA0SzVcxwcCQfJa5aYmOzky0RMXDvS7NzmOarLmXOYdj+SGVSSPE8l0FK7p12A04MrkyxnFw565xWWAO12QVLKldDLWoiqzwKu4vKdo3PUJEckVncm4YK0ZaY3PisuMT5YfyhpL7o/wANv3Ocyn1LvYuRxjo4r0C51A9dTGzTyX6AMSr316KduC2kN6nim3tz1tZlrSM1Se0RyVJwiV8c8/2/HcK4QtKt+5uIPNMA6tIXU4piWG8K4HX+QNDXEZB4rqMXwSyOerWYHCmNT5r81v7Knj1apTNRwotMFvIhcec8JqHRhET3lxeBYZdcTY0alWcpdJJ5hft9exdZYXbU2jK1rQFqeC+FqNrWD+ryMZ3fNb/ia6BY2k3SBEK2MVHKTLPlLmq2602KO6ilUqHc6BbaoS4aLUY2x1w+2oNOrjJXPsjl3hrjLHsbc2lkXnvO7S5nGqmZxcd5hdlioFvbhg7zRErhcUJfVAJkEjRcUx3dUd4frPDFt1WBW1T84IOMn9Vgz3ebP3LbYVRFPhWzAEENXO8ZdZcYLla8zP2bL1MJ4YW8+e+dNFxTe9dheH0mmR1a1fDVXLeVaLu65miLGH5qNqye42CtfYVTRv6bgY5e5efnlyd+OMNTxHT6p5/quI+ta+/qdbbM8tVueI6fWXFbTsZpAWmyh9s8ESYgKkNvEPxPjKzNnxFc3B2qUyF+Pvdme53mV+/9IWHm4Y57W9trTqvwK4pincPZEAOIhevoziYp5e3CbAEQZnb7EKKg49YROi64nvTm8EVGLGFMurMaPnGFsLinEEDTmsQu6u6puGgBla3XZllFurw21FCkARBhbW0p06lcCoYCwLeoKlKm8HNO62+CWVK+xBjKrsrfBTM8YtbXV1LpcKbcYg0ULSn1VAb1TouvwXCaNgWunrKnN5G6RYW1O0pihTAa0eC2tB2ZgIPaXm7Jl6OqpltaTXVHiD2Y1WqvbKoLsu3YRC3VjRLaWu51TW2vWTOq5YiJl34Y3NNbZ2zRTho1KzDZ52Brll0LI0TKd1eswvW0dPERcvU1aqju09JzqP4KFkOaS9jj4Irq1cXhzdHcyifIYATJC9GIprOEQ0zKZscWc8dyoFm139io8fNEq7imKkE6kbJRY97SwEHNIM+xWjv5YxhUuTxQdTiD30vxd22SfMLjq+I1KbnPJ/ChpBHkupubgWralvcEF1B5c2fDwXFYyaVXEK1WkctMtiAr8YcG6ImaaS/b1tUuWqeIcVua5AWur0xuAubbh7PIyxVS2Sq+6NkjmVj3by2NeaxjtHdxZYTySp3VpcXp5Xhy3TnAgTqtVi4zZAq33tPhpx2MSpOW5tKhq1aruQWhrvi5BnULc2jurtyRpm3Vc4/aImxcUVxQ4PvXT3qZX4HhFM1sYtmgd6qF+1cfV+o4KuBMFzYC/HuE6XXcTYXT/OuaY+tez00ccHk9TNy9EuFGPp8MYTSdpltWH7VnVUNg3qsLsWD5lBrVb3A7rpnu4AO2Snc0x7klxmUC395LqbKPfB1KB7pG6BTjCU96J53QEAomlOekP1VuJS3EwgzcIv8A5FcgHuuXTl4qAOGxXDzGp9y3uBYn11M0aju0NQSiG3O4QP3RE5d9Z2S3EoBSnvhxCpziOaAkESd0FufKUXSo5wlASDsgFypU4mUtzj4oIl1dirlLqE66oFh+WQqdrqhIlU8kAIL2QPehLjG6FBSp+ynvSqjiCdUFqjsga/eSo9+miAXb+9C9AXGRqhe4+KJpEFTYIcx8VMwO6HhPBC5Rx10VHZE2iU7dWXGd0DyULWhe6EOY+Ko67oqoOzKOMCeY2QuBbqBokXdwLWialQwBrCJpi49iowy0c5pAqvEBfntUuqPc6oZdOZZuM4qcTuHFxJYDDR4LWufrM6nREwLOVTnpMoST4qsxaRkyVGmCgBhXIURAaXqmDM5LLhCtlSKggq49Xvubf8xVh+vrfaxfYjdl8c/c2ST0D4aeZr1vtYvsVndWqjScWu/0XV9n71438fmeOMe876qPgV7H8WCcLq/2V428fz68Y95X1U/EqmQ0rjMHyVsMFBq3Q+CthkqgbnKvMgV5lIe18pg2WK0kLIY7shARElEPBCDKsFAXOUxjkrMjY5WWs5j4Rip2ojVY7SQYOixsWxJmHUAS4ZyNFVVh8R4xkodQwjOd1zcaDXU6lLrVn3Vw6rUMk6hG3Uz5IGU26gyshpGqQ3ZGwlA+nqEbXFLpugQjaETBzDCc12mixs2qbTJgFEug4Ud/pF3sXZZlxXCjv9JOHku0RVGuKczVIanNMIHAwmMOYwk5tdkym6DKBzdCnMA8UgOlMYSi0HNcEQd2ilNBHNG3dESyaT4CaDKxmmCnMMIg0OITWOSA7VOp6lE0e15iETBBSgYTWO5oUbmMprHJLe1qjRLIadNE6nrusamdROyeHTtoiTQ6Nk5hkBY9PTdZDXbIiTgdPNNp6jVJa6XBMnXTZFTtyE5mySxwhMDoRdkMjxRh2qRTJIlMDtUVo4akHwWp42tPlnBOPUd81lVP/pK2zO0Ql4rbC5wjEKTtnWtb/gcojyh4/YhR+S47Xpn5lwR9YXq/0K3IuOjLhupOgt2jT4Lyv40t/knGeLU9gy5P2r0s9GzERf8ARFgJDw9tNuUkH+suD1GL1PV9PmI2d36FiTy2pUcz61y1KmLrFmOqCDK6q6AdeOzfUufuW5MUJAiCvi8pvJ9NjDtbRzKbKdNkAbFba2rAlzBAI5LkcPuHOvKfaho5Fb2hWFO8fB+bP1rXCWeUS3Jk+EKil0apewHkUwrpY1LBxSplt/NaBrnZtDC22N1IIYtXl0ldHS6effKHr9PrvyPdwnX2o4iCNEtgM6pkSAvZxiMIqHpzEY+FxpI3W2wMOfWDgNButUGl3ZG55rprWm2wtKcCHPW0Tbm2XLLc8lBllxRbqNaS4qZckeKkDwGnZOtcQrWhztcQxupHkhcyULqYc0tJyyqThEqzrxybbD7itxRiDQ5pZb09SfFb29rtqxZ2nIQYXL0LutaMHVkUwB8Vt8GvrfDLGre3dVrXb5iVx5414ebu1THhs7y8ocPYfBguf2Q0bz5IcHw19KibisT8pq6weS1NkRj+IC/uWnqWfimD7SukN0y3pl7ndljZzHYeS5pmvLkcfx/ijsPw/wCS03DrXb+JWDw5gD32dKplnNq6VrajqnF3FLnHWk06T4Sv0Whai1oNp04DWhYxjGWUzK858YiIBTpfJaUCA1omFyWL3PXXTqg7oOq6LG7g21poTmcuNu3wSJ726x3TXaGmMX3AypLhOx1WBQb8qxcvBkUxAT6j8lFz+TR8UOCsy21StzeZlcl9u7emFjby4OB3XG3jc93SbzzhdTitTPVcfFcy38JjFFsSMw+1c0xeTqxjs/cadPqeHKLR81gXI408/e/x12XcVqRZgrRHzB9i4LGaobQFNxgkr0Zitfd50f2OQxCoX1TtCxbSg65vKVNoJc7XTkE3Enfwshhlg3IWRZ31HCqT+pGe4qCM/IBeY9PGGDjlIdfUYDI8Vz+WGkea6G8ovZS6x8kvWgcctQg8ipheXG8RW4rursI+aYXzVjdI2+MXdPm2oRqvqPGqc3RI2cvm7j2gLfie7gR1hzhej0/dw7ony0Suj+MKrkjoMl5Mr0Yrl3efJtXtNyrW3LCTl2J5raQMwJ2WJeUD1gIgTsujKIVbLhW5Nai+i49phXUUHdRXa9syuLwqqMPu2Vp7LjlcAu2ZWnK4NlpEgjmqZ947GEVPd3+C4o26tmknt811GG0TUeJ0ZyX53w3WLXkcgv0bCaxqUGQQIGq87bEw9LREzLoaADcoA0AhZ9KgMs6+K19gesMc1tmwG7LfptUT3ye5q1/uS6jYHsQQjqOlBGkr16iPD06qOzGf2STvKxKuiy6u5Cw672hh11A2RTKJlrri6AcWzqk1rkUWEkwPFanEKz23NVoOrNUFziVN2EPqneIVoibc+WUQ0HF1ejcNNdmlQCD5riHPABB5rb4xfB7dD2SNlz9esCdFpTx9mV5diq7pWK50iEVWsEoVJHtVKvy58ogM9pY1838GXeGqyA3UlJvm/gHFcmcVNPPz8lCCxhncLWX9TMWeAKzBVhlI+5a2vLQQdTMysIZT3aW50uT5Fbd1YUrKmAe0eS1NwM1yfMrNY01rikzk1aVdMe8W1XSnedTwzQomAahHwXI9DuG/fjpGwaiWyOva8+UFZ3S3eGpc29AO0byW+9FfBjifSZRqFpyUKRfmjSZC9zTjWDxt03k+3KrAz8GNCwBsBYtSG81k3JAfVc0zmI+CwqpMq1MFOjxSnOgK3FAXaJQTU1KWXJjzKRUMImgvdoUrOfJE4Epb+whAXJbohEXSlPKElvMbIGVn0qgqMMEckTtklw1HkiHW4ZijL+3aBAqt3Cyaj8g81xTbmpbv6ykcp5jxXSWF+y+ayHTUA1CJplu2lKJ0TSZaZ09qTOkJSCiEOaCjcICWdCUoCXapbnBE4zKQ4yYSgwuASnuGqFz0suJQXIVOghAZQl0IKcTMckJMIi4boC4FApzSDuVR2VvdqhmWygW4wUOZXUOqAOkwgspb3BW5+hSnSUWhDohVl0oM2sIiVkwqLkJdKFzkQhcJQPIQkmQqcCeaC1RdCsw0bgpVTRuaQB5omkc8uYdYA1nkuG4hx431d1Jjoa0wY5rK4j4heQ61t3QPnOXKklzvNEwMwQlvA8VZBA3S3kolJVKBREKduhmETt0t+wQtZIhW0/hGpRkhWwEvB8ES9ZfubH8w2HeVet9rF9jtEBfG33NZ09A2Hedet9rF9ktMhaqNHxVphlb+yvGvj5wPHHEGu17U+1eynFn5Mrf2V4z8fHLxvxGf/HVPtVMhqH7qMMHVLpvzhEqBoMq0LTorlSDA0TmOAaEnOiBkIGEk7K2EzqqpnQokBzpKJpgSdAgYYaUi9vqNnTzVTA8FYNv7+nY0DVeRPILisTv3Ypc9a4kMB0ak4hi1TEKhc50NOwWPTJDQ12hVRk03gmc0/uWQxwOyw2DKsmjv7kDwQAjYQlImboHtMJzXCN0gHRQO1QZEpzHDINVjtMlNb3Sg3/Cjh98ieULtQ8HmuH4U/jx9i7Nm6BjSE1pEpDU0boHbnRGDESga6FeaUGQwjRNYQsdvJNYdUWhkBwhEDBSmpiIk0OCcwzssZuyfR7qING6fSIBWODqmsRc2QmsPZCQjY6EGTTIAMpgIOyQwyEbTBQPaDCYwlKY6YTmFA9hGicxY7UxrtUVlksMOCYHCUhrpTBsFCGS0gRKYDKT4JjVK59IgNKMHZKYmcggyqO6c5oqU6reT2OZ8RH71jsMJrakFo8SFEeVZeT3THZCz6UuI7eIDb17Y9wX3H6FWI/KOhu2pvOZ7K5b7O3ovkf0peHvvJ0zYuBoLgfKj79P3L6E9BjiBtzwriOG5tbeqHfY7965eti9Uu/ov7H1FdPi+InU7LTXVTLiDp8VmX9aLyi7xWnxWsWYg32r4bKKfXYeW6tq4bdsMaAbrbsugbwxpLNPiFzba2R7XnbZbG6uRbXNB/J7YCvirm7GwqZqLTKzC4BszotJw7edfRqNdyOi2dxUyUXLrxYw0WI1TVuI3QO0alh/WVXFIfehtw2l4r3dOHHF9Bpw44s1oJgpg2VNIO3JWtYaoHAEap5xWtX6oPOUM01WG86JedaY+FMouHbB4DAZ0KbTBmVrMKrC8thlMlq2LHmBmEFXcGeNSY4HeNFbWuDhp8eSovG87bhauu+6xd5o200Lb59Xx8lEs7ruPEcfp2tXqqDPlVfk1nigssLusSrC4xCpqdWUho0e1bTDMEtcOpj5O3rKg1dUfqlYni1vh01K1QEjkFzZKTHJ12D2QtLN1RxDabBJBXD8ZcbG+e+wszkozDnjmfBaTiHji8xSmLagDStub2ndL4TwKpit+1waXWzO095XnbvLiz1Ri7zgHBfkFm65e2alTkfYurDOXKJKxbSpTbSYykQWAQITbm46i1e/nEJjFRbhz8ub4gueuq5Bs1cvcVg+vE6DdbTEq5DH1DudlzQe64ujTadSvO2TeTrw8DxKrltGMaZL3QtmwCzwtrG8m7rUPIvOImW7fxdsO2FscRrZWZBsVjPhpHlzt4XHO46CCZWmwOm65xqhpvUEfFbbFKwp0Kg8oWNwZbmrxHZtOxMqmEXnDrusJl+83tBzcNcBsKYK/IuKcQp0qlNp1c50AeK/YcWeaeF1I3y5V+C4mXX/FApn8XQdJC7uonjg8/THLNg3bYq1NCAeSqhQ699NjWnVwEp17VZVu6r29zkFl8NtBvn1n606bPrXlvUBjzctwygCCKYC4+/d1d28eI0XR3tZ9zcVnk6lxj2LnccEXNKoNohFZabGmRRa+O0vnPpZo9RxLScB2XMgnzX0pf0+vt3HyXzx0y0sl1a1uZdC7emmppz7vDh+SO1M1Clt7hRUDlcD4r1pjvEvMnwznUwWyN0q7aHUSdiNVktHZnxSngPGU810ZeFYTB+qrl9CqzVw7J810NjbVLSj1L352t1a5cgyubW5a8bB0LrrW66+ixx8FRZ0mBVYe8AySu4wO9LDlcYX5tg9z1d3C7SwrkkEbrLPXyyeh0+Xd+j4ZcNBBLgFuqTw4TK4PD7l4iTzXU4fcucNTpC7MMOMU+j1TeMNmRqgrOAEBAK0lLqvW8xTsjwx6j+0dVq7yvAfHhusu4q5cy09ev2SSpx8q5TUOfr3pp491VTVtdsNPitRWuW/Jb62JjL2gr43vhaMtruno+lUGvlK0/E982hdBzDDX0tfadVo8jbl3c7iFyA2PctRUuZ5pN7egvcJJgrWm8OVys8qcv5M/r83NECYELXW9bOVsaZ0CoXyNpEwZQXpi3eY5I2nVBffxR/sXHs8y49kVlTVuANOi4mBKwb1wa7UwsuuctnSPgVpcRueysMXNM0xalRrrkEGVtbQta81DyEytNat61+ZZGM4hTwvBq9aocvZyN9q69ePKXPll2l+ZcaYk7FOIKuU5g0lrYX0Z6H3Dr7axxLFK1OMxDKTyNxBmPqXyy19SvUJAJqPdE85legHRDwy3hLgHDrPLFUsDnn3L2Iiop4eWX8nYR+DknUjULHq95Pc6Uir3kCXkQluIhE5KdsiwXHRJqaonuhqWHSFWUgLgOaVVIJVv73vQPKKyHZKeQre5LcZCIC4iEio7QQmuSXboAzwgpXNS0q56RLXK3JTzqi7r7HGKV7SkkB3gnB4dt8Fw1Os+3qB9NxBHJb3Dscp1yGVxkqeKso3TyISS4GdUwtL6ebNmbySM4MjmgpzhO6S4gGeSJ+xS6vdRaAuMpcwjB0S3blRJKnESgqGRorcdVROihUokwh180ROqkoFOISy7SET9ktBWpBQHQo3OhJe9FoU4nfkqzjxVOdIIQKYRI9kHziidshlJQAmEJcPFW/dJJgqBbt1aWauUE+Cx72/pWVPrKpgIHVKjKTC490bkrkuIeJTVJoWzuzsXBYGNcQVsR7DAadD84c1pC6DARcZJJOYyfHxS5AdqoX6JRdJQOLwRukvUmEt70BghA50HdDnVOMhEShdOxUmULVYRVCQETCJjmlPMAoWv/CBF3rP9zU16BsM/X1v+RfZTO6F8a/c0f5hMN/vFf/kX2UzuhaqNJxV+TK39leM/SB/LfiD/ABCt+5ezHFf5Nf56Lxj4+cfXrHxP+sK32hUGjpOhrfYE3NISaY09wRzlQOaiSBUM7pjSSgaNkY2SpRtlw0OqiQbXQmtcSNDBWJUrU6GtaoGNHOVosU4oDc1K17X9dQNziWNUMMpulwfWI5clxt7iVfEqzn1T2eQWFXrVK9TNVdmceatpO/OEGQ1Gd0mm4kTKa3XdFzRyT6Rg+5Y/MJjSY3QZQfqizrHB0TaYmZRWWSNlY3QA6K2u1RB7XRCa10hIBBTA4AIOg4S/KL/YuzXE8IvnEnexdsgYzZMSWkymSgYzdOYsdhMpzSQN0Wg1MZulckbCURJ4f2k8GQsVokpwJ8UQa1G3dLGyNu0oMhhiEzOkB0hMaJKDJGyKn3kDdkQ0coXPPeHsRt5JYMlFMAKQ9nJNYkMOoT2IrLIGyZTS2ahE0wUIO5pjNkDBMpjBqixg2TaSUE2mgyGJreSVT2RtdBQZAdEInOBYSdgC74apQMondw+chWgfDvp2cKVaPGVhj1MFtC7tm25MbwSf3rX+hVxO2x4xu8MZAfdUwRP9Vg/yX7Z6bPC78Z6MrTEWmDh1Y1CB4RC+P+g7iU8KdJWDXTiKYe5tInxD9P3rHfHLVMNtGXHZEvSjEasVqLlzvEd2aTxVHin18YbWYxwIcA4EHxatRxDcNqhjTIa7wXxGeNZTD67GeWMSzbPiGhXpMYXgOHJba5v21adFzXB0FcFUwRrYfRqEOImFjNx66w2uyjWksLokqnFL934Sr9ZQcRyC3N8/+DlcnwJd9fblzdGlkrpL6p/BjquzUnX+TRl+rlrS8m7a7kCtgBLnexa64dkqGNgvcjw+n1fi6Om4OaCOatxWBhdyKtFo1lZJuGsBzGParnFHOymUp7s5WFc4iGuIBSPvn5onhcNvZYhUw2u2pS25hdIziO2rgOc6HHcLihdsqGRoUbXgGUYZardpcY1RFpUyOku7KS7G6Yo29jTcadMmXuHPyXL9aNDOqnyjLsfYolh8jv3dhj/GNK0s2ULLtFogu81wVavVxC6NSpUc5xPdaJWfZ2L8UrtoseGOc7c7LtrbD8A4MaXXVVt3dBuYtGqqrnjw8OZwLhGpcs+U3jha2lPU5zBK63CcVbiL2WOFsdQsaZh9aO+Vyl/jD+MsYp0atT5FZzOVpgQu0ssSoWdBthhFDrqp0Lo0nxXmbY4y8zdj2dXQ6uhDJAf9q1mNXvWu6phlvktTcYgcLqj5TVFW/qmBTae6FHmJdPaGpWWWzs4Ix7tRjd0KNMNO4Wrw0tt7a6vauhGoScaujeX2QOkTCzbzDXXOH07VgytcO2RzXDOXKW1UTw1Qy2tS7q6PudXSqfcGtWq1T3G9kJ+JV22FrToU+84gBo5JN1TFC0DIiRJ81ln4Xw8ubxurNGPEwtp0X0DU4otz+YHH6losfeerbl5SV13RDal+N1K2+Vo+vdU0fnDp2/hL9X4hqZcIqvduG6L58x66dQvKtOl+PrOOZzeQX7V0l3tShg4t6DT1lY5QRyX5LRw+jhz31bqoH1n7grs6j8XJ0/lq/krqFAByzqdzTscLc1hmrW+pYmJYg2vWhkNZyBWPRpVarjlGemNXHkF57vA7sEg97mVhYqw1rUwO6ZWZU1qO5gbFJf2mubyIhBoXAVbJzTyC/CumqyLrFlRv9HVlfQL7HqmvHIr8Y6XLRzuHrzSXtJMrq6f8mO38X4qx2YI6YipCCiOxPNPogF0nde3DyWVTdAhFEaqNaI2Vu5K0olg3lLMCVm8O3H4J1B7u20yEmu0PY4Fau3rCzxDrXE5eatio722fke13mu0wq7D6LXeS4K2uW3FBtSmAWLo8Eu834MmMqtH5O3Rl/J39jciG6rpLG7DGz5LhrO8yho3XQWl6MknkF1PoNeTpPvgEirfhag3wPansrHr4lTp1WsJ73NHbzqGwr3PYK095ciDqqrXhAknRai/vsrC8HSUc+WxznH141uEmTrnafrXN8WXgqYRhdQHtdWB9SyukG5FSzY1p3IMLnOJbhrsHw1oOoH7ltDyN2y5pp69UvcNUCxOs89U6m4mZKs5GdZd4LZDdYFkBErO5KrbEfNDdfxZ3sUD4fBUutaLvCFw7/Lk3eZae8MWrFzt+/Vb28qRTa3cSufu3CoXDmFTD2cH7VatzafnGSuW6RsZZUFOxpEFrN4XQ3l+zCrCpcVTldlhi/LLq7fiF5UqPBdUf3R4r09Gvvbz922pp3vQPwS7jTpCsLdzC60puz1XRoAvvAENY0DutGUezkvxv0Xuj08K8KnGbikG3l42Q0jXLH+a/ZHwA2No18l2+Hnz3my3VI1WPWdnKbUIgrHeiAu/csd3eKc4lKcQgW/ZYxMFZDzKRUGyLQXUdJSnonbhA9yiUSW/mhPdVvclOfpuoQCo6CEBeqqHNqlk6oKe/QrHqDMjcZKWSQrLgcMiW7tQRoRzRk5t9Up5A08EGxwzH7iycadQ5qRW/tb+jeMJpuAPMFcWXSChZWq27ppGDzQdy53LKD5pdRc3a8RPoQKrZbzPNba3xSjcjMKgA8CisslC7ZWJdyQVJGiiUAduhOytATCgCd0D1ZdqlvJQW56U4yo4lKLj4qy6nbqjsrkc0MgoAO6pR3NDKKypRC4w3mfYlmoGNzPcWjzUSgx5OyS8tpjVwHmVrb/iS2swQH9ZU5ALlcS4iub+W/i2eSgb7FeJqNkXMotD6oGrguQvb+viFUvqHsnkkFwmearMJnmi4ED3QqzHxQuQVnChIKBSYQUdwge9R7kvNPggJCd1JQvMBQrIkLn5BKDMfFUe0NdVKFk5lP6QKtgpn/CBF3rX9zQ/mGwz+8XH/ACL7Kb3QvjT7mh/MJhf95uP+RfZbdgtVGj4r/JlQ+BXjF0gEN45x/wDxCr9ZXs7xWf8ARVU+a8XukIk8d4/oR/pCr9qoNI2pCIvkBIbrrPMqPqtptlz2tA8SgyBprKa1xAkQVpLjiO0tQQ5+YjkOa095xlWfpa0/eUHY17tts0uqOawDxWlxLjCjRaWWwzv5k7Lka+I1r0/hajnH26JYbGg0KiRsLzE6+ImajyB+aEmm0NAHglM05ps6KAYADidyUxrgkSUbAUWpkUzATGvMhKZomNGoKtSLP5hGDASg+SjzaKpZzTITqbgFjtdomMJRDKa8FT5ySwlOaJAKBgMQmNOYJJkkJlORMoN/wiIxJx8l2+c+S4fhJwOIv9i7Yaq1BjXEpwMhY7XQmtfISg0GCjDyAkgwUwHNslDJaZCIGEDDARjVKDWOCaHarGbKezklBwdomMGZqUNk2keSUDaITmOCSfaEbQUoZLakGEwOErGa0kymiZVV2S1wlMmQEhgJTWSpVPZuE9iQwxCcxymkGtqEeCa0ykNTmmEpMMhhhNpzPuWODqn03CNkpJqa3QSlDVNbqISkWcx2iMNkyltEI2P1iEpY9ghOYJSWnyTm6DbdFZcx0pcL0uL+AcYwt7DWdVouLWeJheVFdtXA8aqUmB1K4tKzmieRDiB+5ewNYhlFxI1iF5v+ld0ang3pLu7u3p5LK+PW0y0aTGx9p+1PPYiam30bwFxcOI+CcKv6biXUqIp1GzqXwt3i2LEWlKoSQQYyu5L5e9HDj11lWuMCuX5mVHZ6eY81+54hiTqtjUpOcXPb4L5bqtHHZMvp+m3csKdhRxhjG5i8HSQtRxBfC7ohzNZIMjkuVwu7dWsa4c8iowaSVMHxr5RkoPMuzc1xzrdnN9CdFl+H4ZTpknM1usrt764BtzC/LOjeuaF2aZIDS0aL9MrgG1eTyCvq7TUtMJhiNgyZ1KwrlgAcfFOtquamxw1DvqVXjZpmF7UPptU9mvtsQNk6AeymVr/5SJzHxWtqghxnUIWudyiFd6GOETB9Wp5yl9YluqADU6pfWt8UaRr9mSy5I8lmUr3sjTVavrg7YhW656im57iA1oUSfKbmjfNrVQwRPNP6zUjmuQwHEHXNetWE5S/sgrp6Ti7tE6lQ5M8KZjKrqYBY4tcOYS6k1X5nuLn/AJxMkoQ5G3VQ5csGRh9u2td0mVHZWE6uG67S64kZhVi62wum35QRlD41C4qzbmr0wTl810lg22oQ57ml3iSvJ6zOp7PK6nHv2M4fwutRquvb57q1zU1lx7q2+IXgt7Zzid9JWK2+oN06wEnWJWo4kvg9zKdMyHawvO53DhjCpYdo8Oun1n6tnRdZbO6q2z1O64c+XsXLYVauvbujbs2BBJW54suslL5HbGapbAA5FVhOUQwcPZ99MXq3Rl1vT7vgU/ED1gd5bLMsLZuGWLKPOO0fFY1doeTGyrn4Rj5cNjhJqMaHRPZhfqfRHbNtGvc8dpwEr8svKJusdp0p7LXZj8V+udHlPq61bScunsVOn/OF90zwZ3Sljtrg+E9ZUg3LtKbSvxm0w+7xao+4uHFocZAX6PxthhxbHX3uIkMsbZs02OPeK4TFeJQKtYW9PLRaMrWjddW+f0z0YqGA02tBqPzR4o7jLa22WmAxpGuXmsE47c1WbgLEqX9esCHkQFwuwu7uqdq2SdTyKVTuBWEjYrWXjK19cAEENbos6lbmi0AIG1QTTdrOi/Kekqz6zCsQZE5gV+sZw3skanRcJxra9dRrU49pW2qZiezPZ+L5eawgOaNwU2mMroV4lbGyxSvSM77oKe4le7hN428iWW15I2V5syqmJagaYqELaI7KSj9itfe0mlhGXfms9zpJCTXZ2ddVHhUGD3txYuDQC+l4FdjhuItJDgMpduFxNvcGi6JJC3NpfxlIEK2HebdGmYt+i2t4IaZK21PEptahzQQFw1jiTtCTIWe3EHQWnZwhd0RFPYw2U6iwxXr7SS6SDBWNid8XUiRMjYrQ4XddV1lMHWZk7LIrXmZhYRJ8VNQ6fmW2lxinWWxh+sLTVcQc62ewkkkrFNUxAKx61bqhrtupiIZ55RTn+KrwuyMJkDxWixe+Fajb0xH4MI8fvTcXj94nRad5zOG6u8vOe42GSFmUm7rDp7hZtHVFLbGzEBZYdrCx7VkNTiJa90xlCo6Me3kulUNa4IOgaY0Tr/s0SAViYW/P1j47ztE/EXRbkkrh3d5px7pi5aC8rfg+Wi0IqSalR0Bo8VnYq6KRkwCuA4o4j7Jtbd0Ad4hdGnVcxbydmyMWHxbj4xW56mmSaLPBdd0BdGtx0g8YUXFkWNoQ+q8jQ+S43gjhC943x+hhtnTc+pVeM0DYc197dGvR9Z9HXDNLDrVobVcAa1UDtFy9XH+PaHk5Zcp7uloU6VrQp0qLGU6dNoY1rBAACXVgzCZVJLiTufBJcd1PlBL9ikPcnPOhSHoqBzkl6J5KW50BAJMBJeUTzoklyJsp7yDCU/QSie6XKnDMIRBLkpyY9yWTISkwBsGZS6hDSimNUiseaUkJfqlucFRndA6SiLRzoSXEOJVvJScxkoWovymBqge/XwUIMyl1DqhYKjtCkGo9p7x9iN53Snaohm22OXls4ZqpePBy2VPizMYq04/rBc3UJJS3kxuY8EHbUuILGoPxkHzTvllCqJZVafKV+fwN41VB7wdHub7ClD9BBDiNdPFR+U/OXADE7qmDkrEe0qhjl83euSlDu3pJMEri3cQ38fjkDsdvi38dqg7Rz/DVBnDSe0B7Vw78ZvnAg1pWHVvrp29Z3xRNu+qXtBgOavTb7Stdc8SWVsYz5z/VXEVKtR3edmPmUvbUASiHS3fGDtrdgHmVpb7Gru8Bz1CAeQWC53Z1JnyQZuzG/mgp7p1jXxSnGTJRuMJLjOyUBc7zVT5oXApeYzCUuvMhc+AoTCW+SJShM6p79EAaTzVOBaNdUoU7UIVZMqkpErlUdVWZVn8kpVTuyEIfKqq6QlBxBhKDi4EJeb8Iw+JhUSYSwe3T9qUu9dfuZxzdAeF/3m4/5F9ljYL4y+5lunoCwv8AvNx/yL7NGwV1Gk4oMYa8kf8A6rws6UOMK9HpF4lpsZBbiVYSfavdTir8mVfaF4F9Kn85nFH+J1/tCoNbU4pxCvI6xrR5LFqXlxV1qXDnDwCw27e4fYmDYIGh5JBOp80bHGfD2JTU1iAySHSExr+ZQjZRA9j55pzXwNSsRjoKcHSFFB+cEaFExxSKWycxKTZzHFZDHjKNdVjNRZocpQymuAO6YCHDTVYrTJT2GEoPaE1qQH6I2vUUMhhCcxwiJWG16fSMlKGQCJRgy0xqUlNYYCUNpgd42wuutqaCNR4rpWcWWv5pXEZpTGKR23rPZeL0xnE9lpq9cUCjp7hB3A4ktDtnRjiS2+aHz5rjmOgJjH6oOyZxLbtIJBhPZxVafmlcVmlMag7RnFFr+aUxvE9qTzC4xiY3dB2g4kto5plLiS2mSCQuOc6AE2g6Qg7H1ltfApjeJLbzXHpjN0HZN4ioeBTW8RW3OVx7XprTKik27BvEdsPFG3iK3nYrkm7prVKHXN4jt/ApreI7cciuSppiDr2cRW55FNbxDQ3grkqXdT6fcCDq28RUJ2KcziK3B2K5JneCcO8ibdc3iKgORTWcRUPArk+QTWbIh1nrFbnkUTOIKM90wuWanjZE26unxDb+BWXT4gtnRuuMp95ZLDARDrq2N21Wi5sGCIX4n6SHR63pE4Cu+ppl+JWQ62kWjtHLsPfC/SGPGXXZUXlzjnbn/OYdiEjtNomLeWdleXfDuOsrdqhdW9WC3YtjcFfS3D3HdDirBaV1bvDa4Z+FpzqCNFrfSa6CauG3txxNg9v1lnV0uKLP6N3ivwPhzii74Wv21qTj1RMOp8lz7tMbodmndOuafStridQPlr9H94LIwaqTiNNw0moAFx3DXEltxJTFa1rBlX51PzXT0KnVvz7PZrp4rw88OEzEvb1Zc+76E4buDbVreqCBoJX62x4ubAOB0c3dfgnBGJi/wymS6Xs3X7Jwpem+sMhPd0XFjjeXZ34V+i8EuMzK1IntMOyza/4o81z1O5NljN3TdoCVvcwfbZgZBK9mKmLfTdNlyhproxmHNa2pdil87yWwvtHvK565fmqEJEzL3NcXEHVb2ZcHa+Cxn3dR/kgI0Q5Vd1xr9mQ25cN3LExe/qVbcUKZJLjBhFWaW0yB3lh21s4VS95JM7KJJxpvMEpNsqTGTvGq6anUlgLSuPFd7Y0iNltcNxLtZXnSFVybMImHTU3jLqdU1mgk7LCoObUykFZLKknKlx+3m7Io26qmjQFQdl0wPNLfSrXTpFTKPatPxNfPbToU7cGoWukwmW2L3FRrQKBaQNQvnerzuXj7JvJ0NhQqU6rC5+bWN1KtYXF7UcTpT0WHbYk8glzchaJS8NrOuKNV41NR8LzoY5O04XAtLSvdvgOjQnkqwQffPFKt9V/F0z3jssHFrv714FSpt/GOGywbjEnYbw6ylQP8IueS3xytz5YusddMvjmpjMPJYtz2Q4xAhNw+ibTD6FICXxJKXckNkbhXy8OeMpiXL2NkX4hXuHNjK7SfBfpHA9w2m29rVOyxgk+xck6k1jXFo3Wwtrp1nhWJAGJYqYzwm4azecd3Pcb8WVcdvalCm4ttqbtI5rk3fhBLQQBurzhwdUJklxWZh1kb+qC7sUhuQs8s+c1LowwjCLIZTLWaghU6MoXR1qdpZM1eD7Vp724p1wSwAN8Qp4lsNoBaYEFW2Rv8ENCqyqTkMxoUw98LOe0lkXNN2UvA21XFcW3AbRqPcYkbr9ADOsGXxX5R0l3XVFrGaNB1W2q5lnsn+D8D4zqClxFVZsTGi1bHQ5ZvHj+s4mqOHgz7CtbQqiBO697CP4vKlsqLobqYSqjstQHkiDg4AhDV1pnyW0T+lDKgDdfELGrE5U4nO1vkEuv3Qs5mlGqqVYfodVkULogCCsJ/40pfWOpnTZa4dltc8XT2WKlrgJW6pXznhq4ajVewhy3lleuLASV24z2duOduh+W9VWYQ7c6rYGqXNB3lcy6vmjVZ/wB8mUrUOLtlo6oz7M26u2W1Nz3uDWjclajGMYAsszHSHDskc1rOLL018PpNpOgvcJWpxK5Bt6NBplzGwUZ5bGK+5dVcSdSSgDzm1GippOuYQVam3NPfue0kjbRZduJ2SaIlqzLNnaUrR3bCiC1uuiC8qGlQeeR0TRoFh4jUlrWeJVf1ct8p92ThTMlq3NoSqxQxRMjSVk0aQZSAC1PFuJtwvC6tw75g0HmuOueTyeozq6fnXHXEQt/4NTPaI1jcLicCwW84lxWhZWVJ9e6rOgNAkpN/cVsTvqtd8uc7tR5L659F3om+8OG+suI0muvbkfgabwOyORXtYRwjs8DZnOcuy6Fehyy6MsBNS4aK2MXABq1gNW+QX6Q6oSNTqjrPlyS8yFae82yjsBzpSKrvBMdsk1FCbJc5LeQjedUp5RBTyNUp5EI380l/NALyCEguEbpp5rHd3igW4ayqzt8Ubj2SsZ26AHOBO6S8kBGhqd1Ahz9Ep7pRO2Qc0TYSRCAuA5q3HdKeiAPePFKJEqqneKo7oAqughY73ynVdwsd26BbnKEgbqnIavdQC8hKeRCJ2yW/ZAOYAbpTqgA3RO3SH7oKzbzsgc4Hmrd3SlICcRCBz4G6t2yW/ZADqgHNKNQE7qVEr5yA3GShJAUQPQC4gpZcBuVaXUQR72+KVnb4qHdJO6A3OE7pRPaVkwJQdaETaOePFAXDLuhdzQnuoWhf4FC5081SpyFpIULgOaFC9ELzt8Utz+0Y2QKILLtNUpzhOhRPSh3kB5o3VBwL6evNU7ulLZ36ftRNvXj7mV/MDhR5fKbj/kX2eNgvjH7mT/8A0+4V/ebj/kX2cNgroaXir8mVfaF4F9Kn85nFH+J1/tC99OKvyZV9oXgX0qfzmcUf4nX+0Kg5int8PsRoKe3w+xGgNu3uRU+8ELVbe8EGSNlFBsogsbpgEwltTGHVA6m2CE1LplMKBrNgiG5S6Z7KNmqBnzkxqX84JjUDqaYl0+SYgJu6fTSGbpskRCDJY6JRZphLZqEQEFA/wTGJY3CYNEBNTqe4SWprN0GSN0xqTTMpzdkDW7JrUpuya1A1ia3ksdhKc0nRA7mEymlt1Rs3QZDdk1m6U3ZNZuga1NG6U1NG6B7N05qQ3dOpmUDmJrEpiaxBkDZMp7BIaSU+nsEDRusin3QsZPpEwgyG7JrNlj0ySd1kM2QNanjZIanjZATN0+nyWO3vBZVIAoGjZEzdCiZugRdWFHEbN9vdUhWtqjS17T5r5G9IH0YbjB+s4g4WoPu7B7ia9oBrSPkF9it5rJpU2PaRVYX03CCzk5O/6HlPh97fcNXxfReaNeme0wyCv1/gfpFt8cy0biKVzEOcTuv3Xp79FS04stqmMcLsZb4k0F1S2jR+sr4vxrAsQ4TxSrQvKT7C8ou7jgROvJZbdWOx04bssO36fZHR/ib7G9LCT1Ljo6dF+7cH37rW4bTns1NQviToa6SWXVRuF4k4i5EGnVJ38l9a8MYoX0rWq/8AHNAlvgPFeBu1Zasuz3um2codPxU42WM03jTP85ZuEXjqlu6kXhxB3Wu44PyizpV2agc1peFcYYL3qnnR3j4q+rOoqX1XS512dPiMUy4uK5+s4PcSFvcSpOq03QZI5+K5gh1OoQV14zEPo9OUVB26kBDJ0Q0roVbh9LYgK05RL0OdR2Me1C0JzmuInkkucKYl0KkyrOfuNzocEDKuWrpposZ10HE6oBUL3a6KtubPKKdLa4r1FOSZA5LGfjz3F3V6LnKmJhr3MadQgfedUNTBcuPdtp5O3KIdGzHKVOoHPqjOdxK29HGadRpy1Wke1fnlHAheXBqPruE7GVt7LAXUO7ckgL57ZM5zbwtk3Nu3bdCpZVyDPYKbw9ULqVs0c3rVWDersq9MvzksOqz+E6uQUXO1DHarOVbtvuKbgvxGhQGsASsG3quxDi+xt/6KlEoMWuDWxrrQZapwsS/ii4qk9gDTyUwTVP0PPCwsQrtoMzc00VCN1p8auBnDZ08FpM9nPGNyKjiHWOg7ErFx7EnUaBoUzo7f2JNqWGqMzoaFrcarB9xAdMKk5dnRji1TnTAZ2YOq03rBd0uKrXD6TstHK7MPHdbd5iSVyT3dZ0jW2vzHf8KwxibtfOO1Q33Gl9WY6mOtO6x8PxKo2gGudMDdL43rN+VURyWnZfCnA02XTbN1OB3fyi8qU5kkSttWlsmYyjVctwa/rsXqxocpOi6HGbtlvYPqd10QlIItsUp3ZrNacppgyvwfpPxt7LG8qmoOtzENErqG8b0sMx+taPOc1m6DwX430p4m6tf0bUahz8xIPJd+jV+3NtziqcnXr1bp/W1nSSisdHlnisY7RyCdZFxuAZXsVWLzL702zG5RHgrcJaUYaJMjVLqaAx4H7FlypNip9tg8kFZmqGwcTatcTJ11RvfO6rPdFNFcU8lcpNQhoBc4AFZV84fKCFpsXeep0MEeC3wi2ec0zhULtQ7kgtr6pTeZdosGyu2upNaT2gNUJf2iB4rqjt2Vw2fp0FO9e+O0mVK78m61VoTos92rVs7cc+w7y8NalSZ4LBnMZRuMe5BCIuVtbKa1moSmtdMArNo0pidVNL4xPk2kzRbCgzspFGlESFn0WiIhS7Mce1pGVYT2m4vh4NWbWcGMJOyTh7M2eodZWGye1Qx6ieMNkAC3smCNR7V+XdMeJkPoWlN+r9Xx7F+mUtw8/N1X4L0iYn8t4lruY45WGE6XHv3eD1GX8bZ3RHwgeNuNMPw9zXVKGcPqwPmgr0Kt7JmG2VC2t4bSotayPYF8yehlwx1v30xyowTRPU03EeOui+oX9omdZ1K9WXjlP2SH7FMcSlO2UJJesepsFkPWPU2CBDkp+6a5KfugW/mkv5pz+ax3nUoFVN0l3NNcZCS/dAs7pTt06poQku3QKe9Kc/RMeBCQ/ZAuqZCSdk12yW7mgRU2KWmvSnaIE1O8VTtkTwlyTKBdTcJDt00mSlO3QKclP3TXJT90Au2Sjumu2Sn6BAD90h26e5YzjqgB+yWmuEhBAQCl1dimJdXYoMZ6X85Mel/OQR3dKWmnZJfoUApdfuhMSq2yBSUd00pR3QU4SCl5Ew7IZUWEqnbK3aShPdUgFTlapyAUp3fTTslP3QAqdsrVO2QLUUUQU7ulLZ36ftTDsUulqWe1B68fcx/5gML/ALzcf8i+z290L4w+5j/zAYX/AHm4/wCRfZ7e6FcaXir8mVfaF4F9Kn85nFH+J1/tC99OKvyZV9oXgX0qfzmcUf4nX+0Kg5int8PsRgSgp7fD7EYMIDboVbe8FTdSrAgoMkbKgdVTXSia2SgJo7UJobBQAQ5MQMp8kw7JdPkmFAVPulMYNJSmnKITGO0QHm7QTGuOiV84I28kGQx2oThqkU+9CexATN0wapQdlKY1yDJp+BRs7U+SS10FMoyJlBkNMkJiS13aCY1+YwgJjk1rtUlm6a0IMmkU8aNBWNSOhWQDLQgY1xhNa5JYmtQNbonMEgFY+ZPpu7IQOZsmNMFLZomNQZDdk1m6U3uprN0DWpwHNJBTQYQMaZKfTMLHY7VNzckGS1yc0QJWKzcLKaZEIGsTmOjRY7HJrXaoMhvaTaZgx5JLHxyTaRkoMhgjVZDdGrGa7kshrpbCBtMysgbLGpO1Tw/yQGNCFkUX6+5Yw5JzDCDJDpRs3WO0mZT2O1QOHkn0YEE7+1Y1MxuntKDNZWLAS3Rx5r8s6eOg3DOlPh25u6NuyljdCmXUqlMAdYY2K/TWFOa8sIdGYN1jxSUx5eUV5b3XDGMvoODqV1aVcpJ0Mj926+xOhDjf1v4VoXHWAXVEdVV11kL8v9M/ga34f43t8Yt6YpUMQaQWsboHCD/zLRei9xX97OK3YbVdNvXGcN/rLm6jVzw7eXV022cc6l9y5Pvpw49u5a3kvzh1R+G13PGjmvX6LwZWFencW52aNjzXMcWYKLe+cQOy4zC+bxy4TWT7Xptkz4dTg2MU8YsGlsdYGw5o8Vg4lauHbYNtXLibTE7jAK7LqlJpg9sDkF+hWd7bYtYfKqDs1N2rhzBXpYzExEvo9O3tDmK2L0mtc2YeNgVpal9VpXDqzZJcuqvcGw6+c4isxj4+tc7iNgyyMNqio3yV3ZO2Z8Dbj9XJlACxa2IVqu7oHktXWpVWEOa4nyWdZUXVe+CI3lQRsmVtuKheAHElbF12La2L6ph8aBObb0LWiHvyh24BIlaHGb75S/VpbTG0xusNmcRjPdy7d0RExaW9wRUfXd87kufxTicm5DmkANMEJuKYk2jaZGOIdG4X5/i2O0sPqBrjneTJB3K83K8ngb98v0XD+LKzmBubbmV0uE8T16kguHsX5NhGKNu2S3RdhgNxlcG7yuPZjxcuOU5v1bAMXN1cClUI7Yyj2rc4HVFNtxROjmPXFYNVNK4o1YJyuGy65w+T3znjaq2dOZXG3qm5Ik5pmE7CarLS7LgTLt5WkN65jolanEuLqFg7O+oG5d1aMZmaZ5T3fpb8bf5LCuLn5W6S6CFx2F8X2eK0s9C8pv8A6s6ocU4up2LCG1KZd/aXR8rKu8HLGHT3F5TpMJzbLUVcVp1XENEnxK4e74z6x+Z1ZgH5ubdai842qMaeoj2yNFX5Uz+kfMh+jXGJ07em51ZzWgCd1+f1OJWVOMmX1JmalTlp+ELi8b4+ZZnPiNVzaZ+eD2frWutukjhqoesGK0Kbh83OFvh02cx2hnluj3frePYzQxSsx5eGlv5pWtdcWxcHdZo0a6rgG8X4LcxkxSiSeeZbS0NjfRlxW3IcOT91Hyc/ZHzcfd+pdHr6Vzd167DlY1pErH444joVP4LRcAGgucfYuXp4/QwDDjSo31BoLdXB6/JekDpYt6IfZYfWbcXLmw6qD2QFpjozmY7KZ7sa7SXiXENGnxNcYjWe0MpDI1pO5XAYljVXGcWq3TndhxgDkFral2bt0veX5tTJ5orcRlbyB5L2cNcRDzstkzLZhxhZlgwz1h7oWBnAhNZdlrOrBgc1bKJpWJuXRMcKjcw2WPXcBTqHmGkrX0MRNFgZuEy4vOtoOA0JCwnCbXPw5+ez05SiOphBh4y2jQOaY5paZUVSzT3rZrnVaTF3ZGDzW9uml1UkBc/jjXAsEbiVvrlz7WrsgflUgmFtj+9a3C2k13SPetk7vFdH7YYdptsbJocyRuOSyzVBGUb81qqF11LToZTrGp1oeTuTotYm3djlFMtzVTZmIREyrYIiVaGuNSbSpc1nUGJFFkhZ1uzzAVnTjR9OnoshjQ3mUtr2tHigNWdpXNsz4tc84iOzHvq5LBTAEFZtlTyWrB4haqqTUuWN8+a3jG5abfYubHPk8vbnOTHxCq2yw+4uHmGsYY9q+bsRqi8xCvUdJL6h296/d+kK+Flwvch0w8RovxHh2iLjFrOj1ZqOqXFMQBOmcSvY0YxGNvF6jKfD7o9HTABgXRbhjshp1LlvW1ARzkgfUF+kVHlpWLgdoyxwHD6DGZKbKLcrBy0n96fVdK3cUFOckveU15hIeiS3PJSKjtk5yRU3CBbkp+6YXaJT3SUCnuMrHqOMlOfukVNygUXaJTjKYdkpxiUAPcSUlziEbnSlvQLc5Kf3URdKB50hAlztElzimuEJDzEIAe5Ke5MdqlPQLe8zCAc0ThJQZoJQKcYSiZKOroUkHtIKfoEhziU17tEkiUFu2SnapjnJaAHaaLHcNSsh+6Q7mgUToUGZFyKAmEES6uxR5kuq7QoMd51QRrKJxkoUAOeQEsmUb9QlkwgiXV1TJSnu1IQLdukndOdukndJFHZCiOoQHRVoKfzQnuon80J1CsAVOVkQqcgE6oHtRoXoEqnbK1TtkC1FFEEQNbldTHiUZMBAHS+n7UHrt9zH/mAwv+83H/Ivs9vdC+MPuY/8wGF/3m4/5F9nt7oVxpeKvyZU9oXgX0qfzmcUf4nX+0L304q/JdT2heBXSn/OZxR/idf7QqDmae3w+xGgp7fD7EaA2ohqhGytqBrCE1m6QzdPpoGRqjCppRNOqAmabpoIKVKJiA0bECNiBnzgjbuEHzkxvJA2n3k9hCQzkmsQE7VxTGmErmmfOQOadU+np8Fjt3WQ3YIGTpomAiJG6W3ZExA1iaDolN3TGnVA6mQAQVkMPZWKO8slndQNYQnMcFjsTWFA1OpkZQkjZMp7IMlrhomNIhIamt2QZbSMqawgrHb3fcm0uaB4OqbISG7piBrO8E7mlN5JgOiBzeScxxSW8k1m6DIYmt3SmJrd0DW7p9Hf3JA3T6O/uQOaYIT2EFY8p1JA+lonAiUphRjdA9p2TA4RulN2VoMppkJjHAndJZsjpd5BktRgmUIOiMbIHU3EpodsJhY7HQizaE+ARMeX496VfB54p6KqlWnRFxeWT+tYWjUDWfsC+GOD8adwxxNY4k1payjWFUjxaCvTziHC6ePcO39i4fjKLh8QvLzinCKmA8QYhh9R+ttcPoe4OKLa/wAno50fYqK1zY3AcC26ZPt0XVcX4cK9t1wb2mGNF+E+jnxLVxvgjC6lZ3WV7dwBI8F9LXdsy9sg2IDm5oXyfV4cc31vSbP4vyG5sWy4RM7tOyxLCve8N3nyi17dDapQOxb5LoMVoijcOPIGEm4tAbcVQJB0hc+O6ccq/T3deztDDxylb4na/L8OqGiQM9WkTqFy1W4eO85zvetxf2Wei4MzM9h0XL3trcUWuykuXfHUxLp+fOMM04hToy6u8QOQWixjjK8qRSwpmTkXuWruaVV9YuqFw8pS6Ryu0GVqps33H8XPl1OX6Mt7jFTU627vS935gKO4xO4fM1CG+BSzUBOhnzVVAGsNRzsoaJ15rlvLKe7hz25ZMHGMXNhaF7jJjSV+fXV4+7uXVq0OMy0+Cz8evquK3pEHq2bQsGnaOqHL1ZXRji4dnLJtOFb57MUFuDIOy/VMCJ+UAcpXA8I4Cx1V93OrF3+B0HC5zA9krz9zfR5fouC8xE5hC7B7Tc4PRrgS6i8Nd7IK5PAyA4TuutwRxrW15anYtkfELgn9O3JoOJr51lbtqtPfC/F+O+NvvW7qMoqPfyK/ZuJLf5VhDgBLqMr8N6Q+G6mJWbrq3bmrM5L0NFXFuHZE+YfmX34vqFY1re7rUXk91tTRHU4nxp+rsRc4+ZlYj3B2kQUvIF7MY45PLyzyts6XF+NM3uWujxbKyvXjGXMLZa6d4bC0jGJ7ewrRqxV55Sx8ZxTG8Xpuo1sj6MaCNVy9TC7iiCep7fsC7IukeCqfY5bY8cWeU5OANtWplzcrmx4EpLal3SPZubhv9moQu+dQbGYtmfJLfZs+jafaFflPsr/Jx4uLx7P47dHxBeSnW9pWedGuPiTuusbaUwB2QD5BGKOXb6wouP3BWTQUbaq2NDKzrai8HtGFsCwxyQZFFxPhNTHlevmqy6yjBQndVlaJpRJHNWKrgDrorDZTKVHPUaDsqytGTdWTh8lp6pz9Vhi4awNpt5LJY7O1YZeXRixWDPcPBGkaLnMboPuKpDfmhdLR/He5ap7XNuqhIlp2VtbLZi0WH0ixsu0csgdonxT6tHI3NESl0mzLvculzeC3bEJ1lmYDokuBMws+yaGsGZTE0mJo3NG6Jjsx01hA/dB1nVBxHNTyb86bOg/RZjHyIlaq0qZ2hbSk3syufPbMdm0bLObMg8kzOPFLGyi5MuWS3Iqi3rLwDcgrePgDyWmw4ZrxzlttTE7Ero14ubJwPTHdGngVKjMZnglct0I4eMT6TMFoPbmp9bJ9wJ/cs7prvi6/tLYd0MLj8V0/ol4S3EuP3Vy0ONvTzjyXua4rCHjdRN5TD7TcMjQM0BrQ2El5CbWdMl2hJEfWkPWjnmKJquSieyEdXdKd3UQFxCQ8yUx26Ud0CnGEp2gTKneS390IFPIlY9QiU1+6x3oBJkFJemDYpb0CHc0l5Kc7mlPQK2Sajk5xSHoAmQk1DACbySauwQASISnkIzskv3QCSAlOcJKN/NJfzQBWIOyT85MdzSjugB5CBWd1SAX80CJ53QygB+6x3HUrIeVjncoFeKW5M5FAgE6JVXulNfzSqndKDHO6pWd1SBbkpya/ZLQL1iUBMlNPcKSgp26Sd0526Sd0FIHo0D0Cn80KJ/NCgF26AmUZ2S0EQvRIXoE7KiZROQIAUVndUgp3dKWzv0/amO7pS2d+n7UHrx9zH/mAwv8AvNx/yL7Pb3QvjD7mP/MBhf8Aebj/AJF9nt7oVxpeKvyXU9oXgX0nfzncU/4nX+0L3y4qJ+9dT2heBnSgf+s3ij/E6/2hUHM09vh9iYN0FPb3BG3dBZ2UZ3laoCEDWbprd0piaBogYiZulyjpHtH2IGjQpjHpUSjAhA1WN0LdkQ3QNG6YNkqe0jB0RaDGd4LJYsdo2TmEyiTYTGjshLGyIE7IiTmbp9Pf3LHbunUyUVOCNKB1TG6oHDZW3dBKJiBw3Tqe/uSRunU9/cgeNkTEsFMYgezYJzTyWOwpjJDpQZLRATqfdKSx2bzTAYGiB1IwVkMesRhWRS1QPRs5JTDKa3kgczZG3dLbyTWwgdT3CalNIjTdMbqUGQx6ewysVqfTJzRyQP8AnBOo7+5Y5PaHsTaTjO6DJG6axIYSUxhKDLp7JreSx2EwnB0AIMgckcwEkGYTW6jVAxrpCa1JYE5qDKGyYzuhY7XE801pOmqBo3TAJCUOSaNkDabdMkxm0leeHpTcOM4Y6VL5tJhbTufw0xuS4r0OIkSeS+RfTo4aHy/BcZDAzrGijI+P71I1/ofY6a1PFMNc4ZmFpYPcV9w4O0XOF2zidQ2CvN70XMadhfSNb0CctO6DhHmAV6O8LOD8MY3810FeH1uPd9B0eX8HJ8VYdFzUgdlzpWowevT651rWHYOx8123FFqHW/WZdddfevzy9Jtqudogr5vdjU297p8v4g4gwz5G4mJYTIK47EKzqLzm7q/Q7q6ZiWDw6MzBJJXD4tYEn8JrSPNvJUjNvdtHVoUblhJIlaS9oCk4gcltbu2fbVTlnL4LU3LnPcSdyV1YTauTFMhpJWj4jxB7abbanu4a+xb6tLWkxmEbLmbu0qXuIB/dyjfyW8eXLk1VC0D2B4ERo5Z1rZOrVBSptJnwTrikKTsjR7QF1XDOFClTFepq7lKjLPijHDkzcKwlltaiiBquhsbP5MxukI8Os+sqhxErY4hSNBjXDQeC83PJ268OMOiwSmKgpCJJhdZaUH2WJ0wWkNcIK1HANh8vio7usEhd3iti0dRWAHguee6XGYlZONa6pkS06hcHc4P1uZvVfOX6pjLMly0jQFq0T8Pp5y7IIOqvhnxlTLCMot+RV+h7DuIGVqnUGlV8QFzWI9BL7drjSuHSOUL6b4Zw6k6jWBAT8RwWjUaWtpt1XoR1U4x2cM6ImXxdiXAOI4ST2TWaNdFoalvVouIfSeyPEL6zxjg5ud7sg8lxGL8FUKrH56TZ8QF1YdTflz59PXh8/ktMw4z4IV32NcAtoMrVqYLWsEmFxFeyfQAiXar0Nezk48scsS+Sr5yjdeZKMNHhqtVkGys7KKnKQtwQ5UwASj7KkY7WJraIcJKVcOLHtDTAKyBo1VyVyJ0JyhMYcghY7DF48cp2WUQJVFFsqQ8FbVrstAOWpDZK2e1qJWWTfFi2b3PuRpOhSqjD1z58Vn2FENl5GvIpbqJfcO0gRKryMmmvmSAkV2GlQnx0W1da9dnJ1DVh3zfwTGjeVvjl2YSBlpNkHc0TG5i1q2DaQNoGRrlWJSbFWOYUzNoJuPx6TV0YVlXABqmBqsWqCXMby5pCWZYUYpg+K29HaFg0CGMa0CFm0zoFlk2xOUQg6qnvyUy4rNoZhVKHucti12dwHmsPDQadm0nvncrJtyMpeOUlb4fkw2/xh+J9LF38o4lLR/RtLV+zehrg5N5i1/yFNo+tfgnHFybjiW9JM9oj6l9S+h3Zihwfid0WwKr8gPsK9zD8YeFsm8pl++udLz8Umq9GDrJ8EiqrMwOQO7qkyheSgVVSXGCmVCZWPUJQU50lKcoSZSqryDoUAPekVDMozqgfsUCs0IajpaVZjmlPegTMSlvejc7eEl6AXpb9kTyUp5MIBcku3TEt26BTkp+6Y/ZJcSgF/NKqd0oqj9Ut7tECjzSzujcfBLntIFnvIXIj3lTiECX7oTsifuhOyBL+8l1NgjdugqbBAs7IUR2QoBfzWO/cpz3pLyIQJUVmJ0QPMQgF+yWidshQJe9CDKJ4EoQIQU7dJO6c7dJO6CjshRFKL4cgB/NCe6ifzQnuoAQuRKjsgEmEJGZU8mCqYTCAHJTtk1yU7ZALVapqtBTu6Utnfp+1Md3Sls79P2oPXj7mP/MBhf8Aebj/AJF9nt7oXxh9zH/mAwv+83H/ACL7Pb3QrjScVN/0XU9oXgX0o6dJ3FH+J1/tC99eKvyXU9oXgT0qHJ0m8T/4nX+0Kg5unt7giBhLpu09wR5kBZlbdUI1RsagMGE1riQEkGU1ujQgIGUbDDkLRMoh2Sgc3WEaW12yPMgYDARA80DTIR7AIGcwmDZBGyIFAxrjICezdYzTBBWRTdJRNnAohuhainVEHNTGOgpLXzyTGnVA8FGx2qBolsomboGgyjaYMJbXIxui1HtMlPYYWO0wU5jlEoObqmsSmmAmMckIOGic2C0JLTKMEgKRkUyGhGHykMBIKNgLTqgyGOT6b4WMwzomtBHNBlMcnNOgKQzQJrHS0IHNcSmgyEhpgprXaIHN0CcxxSGukJzNkDmuKew6grHant0QPmSEbXZYSmvkpobICDIpmQE5ix6bogLIYgbTdKbuUmnomNf24QZDHEJzHSFjhydTcgc0wU5jgscI2EoMljinsMgLHboE1h0QZARdYRCUx6ImYQZbDBHNfi/pfcMjHeiWtdfOw+p1+Y8gAB+5fszHZgFzPSvgQ4r6Osbwo9o17UtMeMKR50dHuKP4d43wm4aZiuxhJ5Bxgr1B4BvW3WFF07sDx8I/cvKl2fDsXpumepuS4H+wV6R9BmOffThXDq5d2qts0/WV5vW4/uHrdHnUcX6TjNDr8PqMHeAzL8zxCj1mn5u/tX6pWMgyIzACPcvzrErfqcQrUzsXSvmN1S+h0duznrVxtaxzy+k7RzTtCmK2BsAyu+X4fW582rKv6IDo2nmFkWFzTFF1vWaa1F+jmu5exebdS9KoiHI4hhgpzUJzUHd2pyK5rEMKdlLmj3LtryyuMDqOrUKTr+wdvRGpZ56rCLbXEabn27xnOvVO0cF0Y514Yz3fnLqThVLTIAEmVpL66D6ruqjIzVzl2PEduXUzTptLKswVwt7bkVBaUwdXdorqwz7ubKJFhVL5TX65+rAdAea/QMOpGKbQ0SRoOS5nAsLN5dNyty0KQg+ZX6DhVkA9hy93ZYbs2uqJptMJtIbrIKvHqPV27ZmHLbWduRqBolcQ0M1pSnm/RcMTfl1z2h33R3hotuHW1DOapB+pdXi9EOtKDdteSweFKGXALdoEDIPsW3xUD5LRMf8AyFtxinLc3Tj+IKE0KbxuNFpcuZkDddRjLA6wI5jVaCxpGtVyhYZw2x7tpw0wBlULOvmZHCCsLhs/hK1PYhbDEGEviNlvqjtbnzip7NVXYyqxzXCSVzl9hAJdDZkLp308pkrFuGZ2HKFaZqUREeX5zi3D7KuBXji0yQWxC/FsSwGK7mNbGU7r6LxKhUp4RcAwe1C/OcRwNtdziWw484Xfp3Tj+2OzDk/Gb/ATRBNNplaWtSfQcQ9q/XL/AAV1LR7R8Fz2JYCytPZElejhuvy4stdOAJhUXTstxf4O+g7udkc4WrfbFmvLZdcZxPhyzExJQVEkK9ioWzzCsTJN1+MZ4LJ5QseqMxHiE9vdCiVbtjUhN28rJJ3WPQaTcPKyAJlVa4xCMcesaPNbSqCaDWgLVsb+Fb7VuQAWNCwy8tKods38AG8kytTApyN2iPajYBkAVVO4QearUK+Wpa006FV07lYDKZuQHeBWwxBwoWbj4nkkYeyLYHxKtHZFQfSIG+8QsQtDLp0clnBgkLEqN/hFQ+AUXKJiGJUMVCVj0ga1yAB7U6qfwhCG3cKL3PjlC1iezP8AbLoE1bgt+a3SVsqbYG8wsHDm5aWY6krPpnsrLLy3iDWsB5rEuKuelkMAkp9SplpujeFhW34W7Yw666qcYtZvKZyUB5BXbtFOzq1CTBBPsVVzktifcgupo8O3DuYYTIXRhEc4c+6bx7vnbHa/yvGrmsYANU7e1fanos4b8j6JrcmQ6rWe8z5wviKt+Gr1SQSe0frXoP0OWDMM6OcJptblD6LHR7tV7TwcvLri6PckvdKY8wEkmUVAYHNLe7dXUJCXMtlADjm3SakeKN5hIeSgB0BJqCUZOqB6BREJL3JtR0LHe5ADjKRUTXOSXmUCXckt7jKaRIJ8El5koAe7dLOqt7kBdCAajixINQzyTKrsySd0AOeTogIlWd0BfHJAioJKS4ynP3STugGIBS3GJKY4wEpxmUAg5ilndGBBQHdAJEoHGJTCYSn6ygS50CUBOYInCQgnKgAnkqULtVWZAmo2Eip2QFkVDKx6munggAaCULjKI6NQHdBR1SyYTEtyBT90J0CJ2qF2gQLc4pRdqjedYQESUFEyEp7IO6dlS3jVAB1Qu0CJC4ygBUdlCYKFz4GyAH6pZcWIyZS3oKzZhKB2rUQMCELtGoBarKpomVZEBADnHZCzv0/ao7Qq2iHM8jKD13+5j/zAYX/ebj/kX2e3uhfGH3Mcz6P+Fnxubj/kX2e3uhXGl4q/JlX2heBHSvr0m8T/AOJ1/tC99+KvyZV9oXgR0q/zncUf4nX+0Kg5lm3uCJU3YewK0Bs2TGkJbdkTEBNTmmQlI2IGs0Cs6qlbd0DGnZGlt7wTEDGbJkpbNkY7yBwKJqW07Jg2QWn0tJSRunM3QG0lOGyW1MQEzdObySafeTh3kGSzuK2boWdxEw6oCamjdKanA6ImzGmSmAkQlU+8nDvKKQYwnROYlMOyawqQbCU9rhHmlN3RDcoMikQAUxJpnUpw2QGxMkoKaYgdReSNU1pPJIZsFkU9ggcyeaa3ZKamtOiBzNgnMIhIadE1qDIanBw2SWoxugYCcwhZDHEBIZuE4mGhAxpMhZLJCxabpIWWO4EBtcU1neSWp1PvIMj/ACTaaUe6jaYYEGQNkTCBulMfMI0D8xTqbhlAJ1SgUTd0D2kJo1GiQ1Op7IMhhhvgjfa/KaFSnMdZTgkpbSI1T6TyysCe6g8wuk3AKnDnG+NWRdDaNdxAPiSvsH0UOJji3BdnrHyeqaB9gAP718/el7w6MA6VLms0wy8aKv1rsvQ64gyU8Rw7NpTd10e2B+5cnUxeuXb081sh9x1nuAlx15LkeLKQo3TKjdiNSunpPFe3a+ZmfqWn4ituvtHP/NK+T2R2fU65qXK4pTHyVjxvElay3qQZJ0W7bQ+WWxZ4NXP2rouKtM/NMLy8o729CMpmGzbRqtzVqRzNcNWciuV4hw2nWD6lNrrW63GRdnYXDabsrtWHZabigZLlmUclXlMJxi5cGKNSlbVK1c9ZUYDJXIC0LW1bxwhz3Qyea7nGWOuKTbelo6odY8FzWPWxq4pZYXQ0ggvhdevKWeeMN5w/YfJMNptMBzznJ/cuowug4mVxthWrX+OihSJFtaNAd5ld9hTNAsts2nDs3FnSdl3SMbZ+Bog/nrOtdkjGaea0pv8AzagWGLbJ+tcP0RTwS1EammNFm4q0fI6c8lh8P1Oswa2P9UfYs3Fv4kPauqv4uLKayc5iLOss3jyWn4ea03pB1Ewt5dCbd4/qLT8Os/hv/mXLn5p0YzXdlYawUMbrsGjTstvXh+kLXPZ1GPPA5hZ5dLyPJba5rszzi+7GubI1GAtEyFqq1s+lmBEe1dVRaW0WGJ0WJiFBtWi45YKtPdSHF39samGVecvn2rmLzDxk0bJXdXdDLhpHmuduKMFIimkREuLvsDdVZ2myTsFy+JYKaZBaNl+nXI+T0OseNjC0uLWDbqhnYIJEldGGdMstcPy2+wsPkObLfBcpieBZZewSydgv0q/tgx4p8ytZimA1KVIFokOOy9HXs/bhzwh+TXNjkfEarGNvl30XcXuEObnc5mgWhusPDn9ld0bbcmWDQuZqrBl3ksqtQyLDB/CuC1u1eNKpNiq48kZOUEqwMsoapik4+ShN0bREua7l4rbt7rVo7apNAHwK3NB2am1ZZQvE2zGbBVV1lWzkjc2QqoaHHSW2rRzLk2izq6VMRy1QcRCGUf7QWR81vsU12AnQJDG5n1TG6eUql85UJaurpUKVUOWmQNyU6v31j1fm+1bQxjy3Fo0toMB35rKaYCxaboY0J9Rwp2r3eSyny3jwFzw5pIOiVgANa+cSNik4dUL7R7nc3GFlcM9+s/wJWmMFtvfgtoRyJ0WNxVdDD+EK1TaWwjxGqXOogbZlq+k2t1fB1Zo2gLfXF5w5duX8X4TaUat3dtpUgS+s8Ux7zovRvgq1NjwZglu7enbMafgvPvgi2+U8T4PTPz72i3/1Bei9lR+TWFtRH9HTA+pew8SfKVO6kzCdVMNKxHvRCquuyQ4kBG98pbjIQJqOKUXJj0lx3QA526S9xTHFKegGpqEh+yN7ktxkItRbkl8ghNcdUuodEVY1VxBgbJLiU1/eS3FAp2qBx0TJSn7lAtxGqWSJRHZKdzQATqgcCrOhQPegW/dJO6c4pJ3QA9KO6a9KO6Cks7piW5AL9SlO5pyU/coEOMBLcRqjelHdAB3URHZCgxnuKWdUb9ktBDslndMOyU7mgrMJhA5T5yjkCi4BC4g7Kn7peeEFPGqE6I80oH7IKcdCkOcmnZJcgkgbpTycxOsI3bIXd1FqBMoamwRIX7BFQIH6Ijshqd1AKF2ysbKnbIAmFJVKIBcCZVg9pvwVofn0/ag9d/uY3/8AT7hP95uP+RfaA2C+MPuY/wD/AE+4V/ebj/kX2eNgrjS8Vfkup7QvArpT/nM4o/xOv9oXvrxV+TKntC8C+lQf9ZnE/wDidf7QqDl27e4fYrS2kz7gmtEhATdkTUKJiAmprd0uIRsQNVjmqVjdAynEa6DyWdb4Td3dM1KVFz2Dmtc7RhC7/hMzgzZ5oOX+8eIf9ncmMwK+jW3cu/aJAR5Qg4H7w30/xdyY3Ar4f/buXdFNpAObrqg4IYJfT/F3JzcEvv8As7l3WRvgia0IOIZg17/2dyMYNez/ABdy7VrU0NCDiBgl8f8A7dyv7x33/Z3LuWDtQmFolRY4ZuC3o1Nu6ExmE3f0D13LGiU0NA5Jaafn5pw8sfo4clbdlsuIrEW9517NGO5Ba0RGmylBlJ0JpdICQzdN5BA5vJNZukMOoT2boHDZWN0LUwZQgPknUe6ktIJTqSB7E1iQCQmsJQMZunU9wks3T6e4QZLUTd0ppTWRGqBg2Th3UoEQjYSQgyqeyaNljtJndOB1QNp7FMbuls7wTBAcgyPBNZukNcCmscgymbIh3kuk+Uz5yB7HQmZpyjxKU1ENfcgzLdrqpLKQkjwWUyyufzHp/D1qRnqkQugaeyEHOsw+6+iKc2wrgCaLp8l0LHHxTRsg5v5BcE9mk9Mbh91A/BPXR0yOadOmiDnKeHXRIBpPWSywuG/0T1vaZ11TZag+H/Tq4WrNr4HjJplrYfSqEDbUL8t9FvFW2PSC2gX5W3DQ2TzIlfW/pk4GcY6I7mvToirVtaram3IkZvqXwl0YYmMI46wi5c7qabLjM4+LdoVN0XhMNtM8dkW9P+Hrv5VhduT3ssH3aLOvKHW21Sn4hc1wJftr2TRu0tzM9hErqw7MwT3l8fuirh9Zrn9uNtaJo1H0+bTK0WPWnyW9o129ydV12IW/yXEHad8LUcR2ufDqkDYSF5c4y9DGbhr3Pijn5AhYnEbevp0Kw8E63aauHamdFiVqrq2E9syWEjXkueY7t8Yc86iHXOc92DPwXMYU8X3EeJ3jxJtm5afnouoruDab3T2QJPsXP8B0RVw66vagkPdJn5w1XTryUzP4Ps6mWpUfoary5w8l+gYdSIYAB2VyeHsNJzACQ6s+Ggcgu8tKIZQpgCDGqpslGMGsYshtgb2yuGAS5okJbAZghdBw3aPe+oXNhpbElUxhplLoOC3udw/btd3miCt3ffxMLU8PNbbtq0AdGnbwWzvT/BQF0/7XFl3yad34srU4P+VKntW7awGnqFpbIdVi9WNAuXOLltE/pk3/AOVaazH933rEvY++FNx5p5zFoE81fBOUXDcUPxDVg4oYtqnnosp7jStKXJxIWNisPptYBqTqtWM9mjuqRGGArmMQ0pmoeS7HF2ihYsYN1yGKWz67Opbox27/AARrjLS4g5w4eNV2hqPEfFA3WkyfALM4lpD5La2bNGtMmOaxiwhoHhAVcV5mJcliVMVcZye9FfWgcBHJZTrXrsde4icrVk3Nr2TBiV045S5c8XCYpZ9YHiNguMr2bDfsogdqoYX6hfWgBgCDzXE3Fh1fF9sAIa1uYj/zLu15uTLByeO4abKt1Z3C5sCLioF3vGRbUZRuwO+57T8QuABPyt88134ZOfPwtwmSlufFq8J7tGe1YtSPkr/FbxFsZUz+K5vBbyzdmt2HyWja0/e+OZW6sWltuyfBZZ9l8WwZsEaBmwRls+KjiT2anGx+GtD/AF0zICGk7K8ZpE0GPG7HSFjXFz/BqRaYJMKa7K8jajWiIKDmjqM1YfESqgLOYpZqq340pDtalM+CfX78pcAwtf0zqpbKmRAPMqsReWWT/AiEhtSa1No2hPxPW3DTqCRosp8tY8EYe3qrZp8Qthw1Sy21X+s4rEAFOg1sRDVs8CYW2JPMnRbYomaXdfhL+iVzPS7fNtuH6VKdXvXTt1xBs6hq/PumW4GS1oky4OLo8l2aY5ZW87flUU0vQ5gdbGuPsDo0w6ad1TrQPJ4P7l6Gtwy6YAMjnQ0N18l8Teihbi/6VrBrhoxhcfiSvQN7gXPy6CV6UvKhx9XDroyOqWBcUalAGm9kEruHOM6rl+JCPlTVCWlQP2KMuGUpLnSEC3pDkx5OiSTqgEjM4BVRtal049WJhR2623DH42sOSDUPwm7+ieluwi7+gJ9q7ciWykOIhFrcX96bv6GPYk1cJuxEUZXbyIMJJmdUVcRVwq9JH8HSn4Rd/wDZ3LuH67pL2hBxD8FvP+zuQHBr0DS3dC7ggFA7QaIOFOEXo3oPCU7Cb07UHldy7ZLdzQcK7B73/s7glPwe8+heu5cT4oUHDuwW8/7O5Jdg16P/ALdy7stGVKQcHUwW9jMbd2iwqlN1J+V4c1w5Ffo5ZJjkuCxlpbiVXwCixhpblZcZ3QOJlWFpFXvFMcSAdUkmRJUBR2SzujcgcEFHZA/uhGdkp7uSBD9ktMfsloIdkp3NG8pROqAT3kDkZ01S3uhBTkpw3RuJQbtQKUIkKKFAsAtdlAzE6AeKccFvC4EWzsrlivqOY4PB7TdQu7wTExiNlTEdtggoON+81/8A9mcp94r52pt3L9ENNuWY1SoRa35+7AL6f4u5A/Ab4D+LOX6HlBOqB4h0BFX5w7AsQOnydyr1fxH6By/Rsnkpk8vrQfnH3gxH/szlPV/EPoXDyX6NAVholB+bu4fxD/s7ilnh+/J1tnQv01zRGyUWA7hB+bfeHEQezbOQt4exEupzbO3X6YABsraMz9dY2QekH3M+2qWfQFhlOoIqfKK8j/cX2Y0QF8j/AHPb+ZvD/wBfX+1i+uG7K40vFX5Mq+0LwL6VP5zOKP8AE6/2he+fFR/0XU9oXgX0pHN0m8Uf4nX+0Kg5UCD7gms2QATHsCMGEBImIRqETEBomuhCrG6BwMlGAgG6IGEFu7pXfcJa4Q0ea4Fw7JK77hH8ks9qDet0CMahANkY2QUdTCbS0EJXzgm0kDEYEIRuiQE0o0ACMaqJBU+8E126VT7wTTuoDKe4TUtgghMRa2HiVkLqzeAJeBsuLLHMLmEQ5piF+ggEA+J3XJ8QWRtbnrGgQ8zopuJVa1gga7o0IOqKJUhtPcJ7N1jtdBCex2qBzUW5QNcjnVAbRlKa2oWwlA5jKMawgyGHMAU0GEljsrQjDpQPY5PY+FjNcmNklBmMcCEzMIWMwkaJgBKDIY4JrHBY2rYTaZJKDKa7WU5riVjtMAJrHygyWO1lNBzLGBTWOgIH09U0GEmm6CnDVA2mYWUwyAVisEBPpnMPBBkNcTsn2rTWrtaBod1htcWHfdb7h2yJl7h5oN/a0G0aDWjSAslsEQkgGUxoI5oHMTmjTdIpmRKa0yEBTDkxrilQQ4SmN5IHscizJbOSNLHLdJmFjHOj3HbMUxVqPtHljSNyGmF5X3dJ+GYu9lSm5jqL+rPkQ6V66VaIrUalPSXsyZT4FeXnTvgFThrpQxmyqMDWOrGu0DaHf/onmFsZqbfbfQtj9PGMDwq5puBp1KDRM8wIP2L9aElx9i+W/RQx2lecF2tBjwH2jyx4nxM/vX1JT7jTOpC+Y6rCs5h9J02c5YRLFxmgHNp1BqRoVqsTo9dhj8okkLoK7A+2qA66aLU0YqWzm+JiCvF248Xq6soqpcXhcPoEE9oclhVzpdUdgTKzbZvUYnVp7AyAFqMTqmnWdHeMgrinu748OfxSo5mG3LhGlMj3rFwG2fbYFZWrN6h7XsWwuqAr0jSd87dbG0s6VrRZUJ0osJ+pXx7KZQ2mHYbTq31JwAIotHxXR0qeXZaPg0mvY1K5Mmo6R7F0bAss5mUY9gYLc0HYoLeu6HcgV3lkxrWNDRlE8lwF1hWa5tL2npUDu1HNd9akuZTdtpqtsYZ5SOyPV4pXaBEiVs8QMW7fMarUF3V4zSd814W4xBuakY2XR+mH7aymZYtRlDcXc0c+a27NGLWVKTmYsHkdkrmynu1iF4ictSg7mslr5aDpM7LFxQwKTuQKqlVbTr03uMM31TCYttU03eIVG5bVg30kKVaYfWJ+aNlhUXvxLF+taIt2CNfFbPJIMEbrZy5eWlxYSddVoKzQSW/N8Fv8WOq525rtpl53y7wouGmMNRilHrK7Z1y81iPYCJ8E9lV1w5zyezyPisoWeWxqVHDRRC7k6bP4dWq8tku+e4Ptqexc/wCqCtg6mCXxtusK6aKt1bO2ynn7FrE92eTBxa3DbjIDyXD4lTNDH6td8BrKWn2rvsaIGJZeYYHfFfnPSJU+Q4Xe1w7tGmWghdmru5M3O8RjNgVg8nvue6PeFwjzlu3kexd7xNTNLhnCSdy0u+MLhHUHl9WoBLW6khelh2cmay+RCxahJt3hMc8lxgTAVPbmtneJXXEsJDn/AIJT05rfWutGmPELQO7NvTbzlb+zM0qfkFhsXx7Mynqn7JFMQngSpiYMpIu6YrUS0/UuerEtqtp8g5dM4comVzly3PiWQaEFWYxPdnXQ/DUW8oSalUsqBsDVOuNbqkOYELGxCBfNA5DVZ5eWsTDBu2llbLySmbrMvKRdWLgJCxGDNVyjdWuCRW0uu2+xZuKnWizlMrHw9ua7e2ILRun4k4VLikBy3Wc+V48JcTkMfmwt7hjMloxvLdahtE1XNC3lIBlGNso1WuMwpkxKLBUvax5ZoC/Iuly767iEMBlrKYC/YMP/ABTqh5kr8H49uPlXEl0QZynKu/pom7eX1Ew/dPQowttzxhe3hbJosgH/AMq+0w6HmTovlb0H8LNPDMZv3t0c/K3/AHQvqMNIMA+9ehLzzXmQYXK8SfxlvsXUfNOq5fiUxctUDSO0EJZMCET6g8EtztEAO1SHOgpxcsd2pQQu5ra8MOmtWWnLlteGHRVrIN+HS1Ie3ROHZEJTjOiBOxUJkInN1QkQECCZlLemHSUp7kAoH7FFmQP2QKdslkTKY5BCBRbJQubCM6Sge5At2ghKyprtRKACRKAe6QuBx0xiVXzK715ghcDjv5SqKtdxriOaEiUbtigzK8gHeCS7Rqa98FJeZ0UBJcShc5WWwhJlALj2SkPTnHQhKc2UAO2S0TnaIMyCnpXNMcZCXzQA86EJRZPNNcJlLJhADkHzVbnzyQl0BAKElWDMqjugQ/eStpw9iJssQbSccrHLWOEyhIOYPB7Y2KD9Oe8NGhkFJk+CwcDvBfYa1zpLwtjlAQCDzQnvSmZdEBaZQVPkFJ8godFEAKbK8qmVBCZQEQiccpVAydkA6q6ffKIgRshp98omnpp9z2/masP19b7WL64bsvkf7nt/M1Yfr632sX1w3ZXQ0fFQP3rqe0LwL6UTHSbxPP6Tr/aF77cVfkup7QvAvpSbPSZxP/idf7QqDl2GR7grVNED3BWgNuyJuiFiNASsbqhsogcwgo4SqScDogtx7BXe8I/klntXAuPZK77hH8ks9qDejZGNkDUaCvnBNpJXzgm0kDRurkIZUQMDgmDZIbunDZRIOn3gmncJVPvJ3NQGBwkJiSzvBOlQCBCw8Vs231lUEdtvd81lKjrp4quI4QMLHZXCC3QhGCIWdxBYG0riqO67da9wiPArUGCnscFjtTWnRBkNITJSGpo3QNZsUxu6VmhFTdLkGTu1E3QoW8kaBjUwEyls2TQdUDqZ8U5rgOaQ3dH4KsjJcZhMo7pI2TaW6mBkAhMp8kmUTHRCkZQMJrDosZpkp9NA9hhPYQVjjZOpIMhrgWo6boKSxNbyQPo0zVqsA1JMQu4saIo0mtAgxquc4ftRUqms7VrF09ARqfnaoGq9fNUDqjlFoMpmG6o2uhKB0RjuhCTxqUwaRKSHRCZmkBJVPYRoikJTTsjVQ4EZ2EDtBzdfJfB/pz8EHC+PLTGmg5Lyi1hPIkFy+72d8L599OHg4470W0MVpUya2HVy9zh+bAVh88+iNxE22xbEMPc4M60Gq1s75W/+y+6MKuflFpTedCGgf5rzI6Icbdwxx3htwWOFN1VtF8eDjH716M8I4o27stDIcA9o8v8A4V4vW4d5l7fR59oh1LakvA5FawNFG/eJ7Du75rKY/tBYOLVMtSjWbo1p1Xz+6Lh7WPlzGI2/V4w1wEHNJC5nHAaV650d4zC6/G9LwVPFc3xBQ62j1w3Gi82qh6mPhoTUmD4lZuMsdSwCrUGmZuX4hJsbX5XmaN2La4ham84a6sd4VBPs1SPKZ8NrwhQ+TYDZU3aOLASuipUi/YStHaNNLDbYN3ayF0WD3LK9MO/M0KrkybnD7IdQWvZo3WStnZOa5jSD2RosSzu21A9o5hMw10h7PBy2xZZMu/pgVaD27ggLZX5/gum+6xK9PraD43bqsiuZw1pO5atp8MY8tZTkthW9vWaluo5qUzr7kyVz5RbW6avExqAduSxrXDauJVw2SKY3K2eI2hrU2kbrOwW26q2J+dKiIpfLOoZNK1ZaW4pM0jc+KXWqgHaOUp1YluaeaxKhzMPktf0w8y0WLVi0krlL+761vU0mFznntO8F0+IjrcwWiqUGMqSB2lm6MWnuqrcJsHveexRGgWTYXFevw+2rWOU1RmDT4LW8R0jfYjZYfSM9a8VH/wBkLor+g2jZspNENYIAWo5iqQ1jisO5aWXlqCIB/wAll3wyPpt/OKDEWRfW4/N/yKR5Z5NbigzcQuby6pv71+YdLzYtbOzBg3VQM9pOwX6he9viKp5Um/vX5h0r0nXXFPDdFvd+V0p+IXdp8uXNhdJFH5PbYXagRlpQR7ly2DU2VcCxYubJaN11/SJRdd8V4VbfNcw6e5c5YWvya24hocmg6e4L0bpyZOcwHDmYjY4jcVCQ62b2Y56LFoQ+zaeb9SPArd8MtDeG8aqDnIWmt25bWmfFaxlcMJ8sauCBTbHNb+y/EtHktHX/ABrfat5Z/i2+xNn4rM5nJPb3QltYmDRVhTIL3ZCCtOLbPiLq0aLcObnSDRDSStY8MmDWH8MasOu7PirgeQWxqs/hjfYtfWZ/per7FXJfE+oYpu0nRaq0ZNV7p1HJbKo13VP9i19j+MqexVa5eGTYOiq58bndVUpl1w55Gg2Usu4famVnQEWjwzLFnWP018Fn3hdStnxuQsPCG5hKzrzsubTdzRTJjvqttcMqQdGtLifAQvnXFqxr4tdVO9meYK/eeMLj5Fw5d1G6Hq4X4HQpvublunecB7//AIV7PT+Hj9R5feXom4OMN6Krau1kOuyXz48l+0O7JcPMQuU6IuH/AFX6OcCw4iH0qALvfquqrGHLpcai7zXKcTP/AIU1dLnlwXM8TfxpvsQaZ/NA7uo380l7oQC5wB1Sjuo4yUDzAQC5bbhn8ZW9i0xd2lueGfxlb2IN84iPclEiUbko7oITJQP2RIandQIc4EFIemeKW9AKFxEInbe5KdsgA6qiRBV8kDuaBbiNUt6J2/vQvQCT2UsyGo5VOOiBJkwuDx38pVF3q4LHvylUQa93dKUSAmOPZKS9AFQglKcZJRuKSXQUEelcyjJlBzKAH80CN/NBKBDkEI3IQdEAu2SzumvSjugo7JDt04nRJdugSqJVoTugEaKnOCI7JZ3QAd1SI7IUG04XxF1lfmm8xSdsTsu3JAjXQ7L8xlzSzLo9pkr9AwG+F/ZNLtXNCDP2BQc0btWygGxQAd1FDuqQSQpyQovmhADzJVDdQ7qDdAR2Q0++UR2Q0++UXemn3PbXoasP11Y/WxfXDdl8kfc9P5m7D9ZW+1i+txsFdRo+LPybU9oXgZ0p/wA5nFH+J1/tC99OKh/oyp7QvAzpU/nM4o/xOv8AaFQcu3b3D7EQ3Qt29w+xE3dAQ3RoBujRaBDZWN1Q2UAMoiT2q0LNkUSiEOy/QeEvyM32rgGszAr9A4UA+9DQN5QbtmwRpYBCNu2qC1FIJKMN2QE3kjUYBoigIKbumjdBEJjdgVMBjeSa0wFjgnMNU5urdVnPkHIKNmyBrRmCcGgclIpiMbhWGgclQGqDFxiyF7ZubzAkLjA0scWvHabov0A08w9ui5HHrJ1ne5okO5q0DXjdEltPb8jsmIG0U+n3ykUU9uhUSDbunNMJQGiY3VuqgOD5amt2SQAAnN2VgTd00bpTd00boH005vJJppzeSrIaNkTN0I2RM3UwHDZOopDU+nopDW94pzTCS3vpsIHNdITWLHo6rIYga1ZFAEkNG7isdq22CWZr1jUI7LEHTYfRFG2pt8llcgkU3SARoOScNlWQ6nuE1YzXEHdOaSRuphaDG7p4dAhY4TWmWqUmAyUwbJA3TWGUlEnt2TW7pTUdN/aVVT2rR9IfDLONOBMbwa4/EV6DgB4mJ/cFuG1PNOY8ucJMt7pBVh5DYhb1sFxWtReX0a9vVfmYQQQ8OOX9y+8OgzjL788LYZdmoHmqxtOoJ2cBqvm70seDDwf0r4g8ODKF875SyBpoP/Zbj0V+MXUad9hFV+lNvXUdeZcJXJ1Wvng7ul2cMn22aoM5e6dki5p9fQc1a7B8Q+WYfSqTPzSPNbAVCBAK+Yzx7TD6PGbqWkuKXyu313pLT1h11NzXLfR8lv6tN2rHha67sMtUgHXk3xXkZxUvRxz5RTQ4XYutrp7tgTotph1XqqdxRdDpMwUqoHU3HOIcDoFk0cO62kblmp5tCzXOoHshhMDwWzwEkGo35sqsKw5t3bvJgOOgC2Nrh4shA57oNhh9VrHTAbK2eGjq7qoN8xXO1bXPTOR8PnQLbYLWcXhnzm6FbYssnQ0xBePJOqszWMJNNwc4/WsmiQaLgdRyC1nwo09MZdPNZNLdaO/xg4dcvFRv4IbnwWxsMQoXtEVKNUO8vBYStDPGtNw8RKRgmIC5pVWj5joWQJa0yANIBWFhlj8hfcObo2oZAUExbYVn53kpFXuI+6ATzSa9QBhUS1jFo7/vFamrTzOWbVrGsXmZgrFcSqpc/h1P5TxPcVXaMp04BW3v+4kWFqKV3W8XpuIOOg5LbFVzGJfx609qq8A+WUCRMSUOKPDL61J2zwmVhmqtPkfsWsM58tLXJPEF25xmWsjy3XDdIdPNxXw//e2/au3pjPjFwOZY3965Ditvy7jfDaJGV1Mi4aPABy6MZpzbIuWDxLaF/HWFv5SfsWluaGTiLHKEd+kHfauwxih1nE+G1SJAcY+C5i7aTx3i1M/OtgR8SuvGbc+cVDmOHKeThXGR/Wcucp/xZdZg9PJg2N0OYLjC5PMG2zgNwurBz5eGA4xVnzW8tX9hvsWhc4deAt3RIYxgPNXyRi2bNgshnd9yx6ciJTQ+JQDmh6lFzSTKAdpyRbVSXVAToCtI8I4qYQ67fJzHksBn8frrIw1s1a7zrrosa17dxcPOs6BVyTEUyaxy0nDyWvtGZGPPis6uZafYsZoAZoqgaTckpNZ2d4HmnZ8o1WOztVweRSBv8KZ+DWa5zat2ZOwSrJooWxeRECViU6wDatRx7R2KvxZ5OO6W8WbRwpls1wzVDqFxnRjw2OJuM8Kw0uIFzVAJbrAkf5IOkbFBf4y6kDmFPmv2H0NeDvv1xrWxJ1KadrT0cdg6V7WrHjg8bdl/J9qW9v8AJLShQmRSptYD4gCFHc0bzmAdBaDoB7NEh7jG60hhPcL/AN65viT+N+4Lo9zquY4mcRdN13ClDTvekPMymP3Snc0CjslO5p0SClPEIFHvLccM/jK3sWmO62/DJPWVkG+c9BMonAQhQBUdASS6QnVBKQ4BqBb90KN8ZT4pUoAehPdVVCc0SqcdFEgHOhLLpKMid0ECVAXUMEJb3p72ggrHABdqrCkp3eKa4QgiUC3bLgsd/KdVd88QFwOOflOqgwDslPRk6pdTZAhyCExzSluBhAJ3VFQTzUOyBT9isd6yHc0l4CBbtvcgTHNKAiAgE7JR5pnIpZ5oFP5oEb+aDL7UWgt2yWmvaUBbARIVTgrAgGUL5lESUd1SMtS3IqpbfhfEzZXj6TnQyoVp3bIWnK8VBoWHdB+nOdECZbyQFsGViYTcfLrGk9plwEFZoBcCSIAQCN0LkSB4KCKO7qgU3QArG6hbqo0QeaSCOyGn3yiOyGn3yqrvTX7np/M3YfrK32sX1uNgvkf7ntp0N2H66sPrYvrhuy1UaXir8mVfaF4F9Kn85nFH+J1/tC99OKvyZV9oXgZ0ptnpM4oP/wC51/tCpl2HLsEj4fYja3VAzRo8wExvikeFoSIUk+CJWBKIlGmU5rNAUlqyGd0JKFomblVujYwyq2DZ3Su74S0wxp81woblYV3fCWuFN9qWN21xKsHVU1pCsblWBjslMHahLjVMYdUBDRE3VCibogLKibpoqVjdRIYGyQU1ogJbdwE0aaKoJneCcks7wTlIjXkprCNEprCFY0KDInTRa3F7MXNs8xmcNZWwYdFMsmNIO4RZ+fhmR2Q7go8q2OOWPyS8NT5j9h4LXmQ4Dx5paJMpM0TRuhYMoRNElEGt2TGgAaJUEQja5A8ahNb4JLXaJzfFLBN3TmxKS3dGDqrDJboja8pVM6JgCrIe06BMZulN5JrN1MBrU5phJamt3UhzT2pTWulIBgprDKB1LRZDEimJIWQ1sKtg6ckgeJgLscOtBa2zG6yRqufwCy+VXLXu7jNV1QdKWGtGUBMa4pbTIRAwixwCMOIS2u0RjVTCDxsjaYCVn8kxploKksbTJTQYSA7KUwPkIg9ryQib2SlMdsmjVKBjRQOdLg3QkR5KsyBzjnyjSYPt3/yQfM/p1cM2l7wZh+NPaGXVvUZb5+Zl+v1FfHnRtxE7hXi2xvA+KZdD2k6QfFfv3psdJf36xihw1a1Q+3tGh1fKdM8yPfsvlllUNftG2o5KZi8ZhMT3inpFwFi4rTTz5qdYirTPKCAu460zECV8vej9x6ca4Zt6LqhN5YHI4E6ub4hfSNvdtuLalUY7NLQSQvl9+qdec2+o6fOM8YgzEWE021R3pSalQPosf88DdPfUzMIOrfBYNaoGggaDkvH24XPZ6OE1LNbYsxKiRoKkd5HgtsbBr6FYZp0krXW1+aFdgk5ecLoMzHNzNEyN1zTjEOmJuGBV6zDbovafwZ1jktnQu23AMGdNEl1NtakWOEzzKRbUTQe1o0g6lUotsPCO8AsbB6F1YYu573l9GoZErMtmGpV8lsnWohrxod9VpiZQ3lIgmRz2WRTJa0iBBWJakOo0zzKKveNtqrabgYd84bLWfDnmac5jlmK13UoP1a9vNcrwng143FMQtG1nNgk0xK7Hiqo2ncUXsIM8wsbC2stsapXDQA5wErHs18MzDcQrUyba9aadUbHkVtWv0BJ08lsbixoX1EZw3ONQ5YlSydTZllpA8FWZj9LY92NUuWExmA9qxL64p06L5eJjRLxDCXVxLKga4LTVOH7ys+HOLgVRoq1pF1Go8nQmUl/egLoKODttrVtM97mtXfWgoOkEe5ENRbN/h7TOgGqmIQdfAlHbObUfUc0gmS2PCEi8BdTnktsVXJcQnLcWhH54Kz3CSCNYC1vEgLq9u0bh0ym17p1I24E9tw+C3hWWvoNA4hqgmOwCfcuRpn74cUYlfOBIt2Gix3KfBdhXti7iRzSYFWnC19PC2YfQfbgAvc8vqO8TKtDGYthXlE1L7D3kd3U/BcdWGfpOuGnRrrZo+Jcv0C4YOrY6JyrgbpuXpHov2FSk1vwLv81vrmbc+cOetndRiGO253c1zh8JXF1hlztOhJIK7C+/l7XpNOVtYEa+Yhctjts6zxW6pOIkPJAHgvTwcmTTwXXIHuW6c78Nbjx0WpowLppOxK2lQH75UKfhrK2qJZeG6B1AVVT1bwBrIlQHtx4LHNUvunH5rdFmseDlZmHvWvtKnYuah3nQLKuanV2byOeiwRFPD55uMFLlNsnDdLeofGVj2bcjXRr2uayKH4LDyeZCXbDLQMnnMomFV3CFiPq9UGg7FMz5yfAc1gXNTO7yCtjFokdSrIM+6E3DAK1UDnK176jgZIJG2i3+DW7KNLrj4THNaVEM5maZ9/UNG2DG6kiIWjx3EG4fhlasTGRs68ysy4uutuC+eyNgV+e9IuOHqRbNdGfQhbacecuTbs4w4K+uXXd5VrHUmSvvz0UuCG8KdG1C7qMLa9+/rMx3ykcl8TdGPCdTjHi/DMKptD+vrNL52DAe0F6ZYXh1LA8HscOoNy29rSFNoXrfqnkzPLvI6jsrYjYn7UgnME55zDwKURlA5p4TEFuOVcxxOf4UPILpnGSFzHE5/hQ8wiJac9pLfpKMuhLc6SUQWNil1EyIBS6iBDtJW24X1qVlqXayttwvpUrKtjfnVLcYTDolPclgSZCRUEgJubRKqGAFaFoJKmVWRMKKJRJFRvaQv0CY8aygcJChBSEiEREKjsgU9xAKUNDKZU2KWlgTqhIgIjohdq1WCz2iAuBxs/6Tq+1d+BqCvz3HjGKVRzmVEjCIHigc3MFJMqOdlCiwpxSnO0TDqlP2SwBMqjsoodksKdzSnpruaU9LAl0oHNRKnbJaxMQCgOpKMlAdCllFuEFVPkEbmylkQlgHnVBm7KY5pKAsIEJaSnOJ5IdjJTAzdU9uiWFOeDokndPNMSlOpkHcJaKCWylPZunKEAhWVbfhXEjbXXVOMMdoPau0iAdZ8V+Yy6k5r2aOaZC/QcLvBe2DKoMkCHDnKDJ2KsiVC3UajUSogXlVJhEICETCpUlXlVEQkpQ7IaffKI7IWd4qqXpr9z1E9Ddh+trH62L63bsF8kfc9uz0N2H6yt9rF9bjYLVRpeKvyZV9oXgd0o/zlcU/4nX+0L3x4q/JlX2heB3Sj/OVxR/idf7QqZDlmglrfYmNGiGl3B7AmDdViVoVCJgKiNim0StrI5JgEKDZRQhY3TWpQ3TWoDOtMru+EgfvS32rhB3Cu94S/JLPag3QVAGVaJu6m1qWiYYKsNzImsgqVUBkhHCgaQQUaiZFAyrG6Lq8qobqAxgJcE3YoaW6J3eQE0QQTsm52+KA6gBTIgcCq5qNVnvIGNKNrZ9yWOScwotDBxuybeWb3Edto0XGtzNe5jhBC/QnAEEESCuRx6zdZ3gcGw0oUwgUxo2Smp42REwsq2gnkq5JlLuogQ2T2kQkpjToga3dGO8gajHeS00awSnNbCVTThsiDW8k1mhS2bhNSwxqa1LGyNimJDPnBNpJXzk2kpkPaYEp9El7oGpWOO6ttgNqLm7bVI7Dd1UdFhVr8kt4iHHdZzREBJa9EH6otTKaQEUhJY6UzkgcwgiE1oKx2GCE9j0tEj5pzNGgc0gd5PCmJQtw1RNMBUTsopDWlMYSktMJjHotRuYDc8496/Pem/pLpdFnBF5ijnNN49pp21InVzvJd66qGkuq6UWA1HH2Bee3pV9KVTjzjSpY21T/AEZYk0WAHQv3J+tWpV+NcR47c8QYpc313UNS4uKhqPcTMklasR4qnd46QoN0I7P0Hod4zHCPF9vWc/JbVoo1Gk6Qea+6OFMTZUtm0w8dW5gqMdO8iV5ssdle0gxBlfW/o79IYx/B6OH3FRovrTTU6lo2Xndbr548oep0e3jlUvpBlTM3UrFxBuVoIKVb3XW0AQpVrdg5l83GPu92/wCVwxRVGgBXQ4JcmtSyOMwFyTn9XWLj3Vn4ZiBY8Ed1cezX3dOOdQ32KXz7c5WaE80eD3brh+Wpr5oLkMvqQcBqArwWlFzlWXy2sZW6PD6eSoTyW4o/hGkERpotfa2zqZ1WxpCHBUiKWnKzsL7THMPIrIxGybc2roPbaJBS7KnkqP8AMys/SCDzELX9OfOe78+xWtULWMfJLDzRU6ri6m/aAs3iOz6usSNitY2pBa1c2fl14z2dCMRrBmj9VdHEnuMVHFYjhkAQAyZ81ncrN3TuqTxLXa85TG3BeNCI8QtG1xadFm2TyQZ2U2hlV6kUnnUmN1y99dF9QydF0F9V6qk6fBcXjFwbayrOPeJMKRrOFLh9Sli1d5JayocpPmuidbzhtNxGrtVh4HhhsuHqLC3t3TpK3V/T6q0ps2yiFpE0inGYnYNq3LHOHdK02Kl1I2nZ2qQupvQDUfO653F7Z1VrCPmvlbRlaJhL+m0YzZ1wdCAJWrxfM2+0GhW5flfQpOPeZzWmxp2Wsxy0hlMUwsRufk4Y06NcQJXFcSZbTi7DKswXQ2feVveM7p1nY2lfkazB/wCoLnekOs1nEGBOb854K6Ncd3Lk5jGjk4/oOb+c1aXjeHcSViPCIW5xlhHF1CofzmfaFo+LHZ8erO8yvT1+HJk0VJua5aPNbOgeuxcNPzQtbRMXU+a2WHDPf16ngFuypsKNYG4rSdAEm2JOZx8Unrg22qP+c4wsigwst6YO7gq8YSXidXLatAO7kFxDLakzYk7JV87PWpUuUorwzcU2eBVJGTWf1drTaNXHkk3TupptpNMucNUbjmqtB2akO7d1nPdCj9psF3UFGmGt1J3WvfzTripnqJb25+yN1thHuiZXZWxuq4juzqtvf3bbSm2jT750gK6DaeH2eYjtELTda+s8uOrpkexTNzNMZyVcXLaFu+o50Ab+S/IMexM4riNW4PdnKF2PHGOfJLX5JRPbf3ivzwyRHhqV6mjXGEW8nfnymnS8B8XV+DeJ8OxO3OV1vVAcRzbzXpRwdxVacZcLWWLWtRr6dVoDoM5XcwV5ZZgJESDsvpr0Quk7724weGcQrNp2l3+ILzrnXVTmfYj3TBGoSy6d0QmSHAtcCQZ5pZ3ULQrmFzHE/wDGmLqBuuX4n/jTFCJaV+6VITXbpJ3RAajvBKJ1KY9JPNJAkiVtuGfxlZac95bjhn8ZWVVqb5xEJNRMdzS37IUWl1SICYlPElLASFJChaIQoiS3uCo91FUZ2kLtBCIKIQu2TOSW/dAp4JBSyCE87JT0C3ghLPdTnHMlEQYU2FkkELgcdA++tUrv37BcBjv5TqqBrnNG6XU2TjslPRNEkgIHajRMcxCRAQmCFDsrduqOyIKdzSnCU1/NAi1FbKjsifsgPdCJKcYKBzgmFspT2wghMJbkbuSpAB0QO1lE/dCiJLdIOgQEk7pzt0k7oi1IHo0D0WLhVsjQv2U2oA7zvpC3PCt/8luBRe+GvPNabkhbUNGqyoDGQypTT9NyEOJ38PYoRCxMIvW3tnTqTJiFmP3RNBdshhE7ZQbIjwFVoSidsgHeSS1kBRgAdqodlX9IFUt6Z/c+f5nMP/WVh9bF9bDYL5I+59fzOWH6+t9rF9bt2WqGl4q/JdT2heCHSh/OVxN/idf7Qve/ir8mVPaF4H9KH85nE/8Aidf7QqZDmWcvYEZEhC0CB7AjbuqQtAmtRIhsrgKUSg2VDcq0QaEQJo1TBslsEuTg3WEFDuFd7wl+SWe1cJlgRGi77hMD71N9qDdMRZJ1VBpGyY2QEXWwQCiVNVqbVobUUIWolBSImMlRokprQAEKQNhEN1BqUxrR4IhTe8ExUWgI2iWoKbumQlt3TUFZZKY0QELN04CQi0CERqsDG7U3tpUbHaYJCzt9ETRneSdZEFC3AO0/B8wnN7oWTjFj8iuyQ3QrGb3QiJkXJGzuoOSZTEtRBoEhXkQg6pzRJQGEbOSFWDqi57O8E3mk0904IrJreSazdKbyTWbog6n3SrG6AGBoibyQOG6fR39yS1G2dYMFTYycpd2RuV1mEWvyOzB+c5c9glubq7a4iWN3C6+k0NABGgUAwmU9gltRNMGEXOTaeySCja6DugdMI2PS2kORgAIiYOYns7oWPS1TZIRFGJjdkgOJO6a0mFNlGDdEltJkImlsNzOIk9o+ClZ+Rek50n0+AOjq4p0qwGIX2aiylPayEQ4/WvOW9uX1qzi4kkmZX7H6U/SMeO+kKoyi8m0sczKZnTU6/YvxRzi7cyrqKUUUQW0kOELpuBOLrjgziK1xK2JHUuBcJ3XMDdGDqonGM4qVscpxyuHoPwTxla8S4TbX1tVDqdUdtoOxXVOumdSWuEsfufBfFHQl0pVOEsWpYfdvJw+scpk6MK+tsLxyncU2MqOzW9ZssqBfPdTpnCez6PRvxyiv2bdOFKoaTzLHasd5K7K7FN+Vzp8FiXzS0/J7gkN/o6vktc99SzJD9Hcj4hcEY26Zmpt+g4fiGgHJdLY1KBc1zRD/ABX5vg+JteWscZkLqsOvwSBm0C5tuFeG2OTubSq143WdReAQOS5a2vS1gLXLcWt7mAMrmmKaxNuhoVcpWZTqZngbDmtNb3HiVsKVWe7vzUeYRMXLluL8Scy8NIMOXkVz7a9R5D42XVcWW7H27apgOB3WmfY9Sym4a0nCTCwyinVj2hsRfCpZh57o3KwqWK0KtTK14R1qE2L20x+DjZcZ1ZpV3CkDnBWcwu79gDwCDK2NoMjZ8lyWDYnVaW0qzSCeZXUvrC3tyTzG6rSWHjF+1wLfJcnVszjd621H4tpklbK/uOtzaSUWDUzYWtW5e0B5581KG7bTb1lBjNRSELHxciNT2W6wkYbeEW/WuJlyw726NalVcT80q1pae7rsrmpUZtMFYldwq0j7EFs7+BGebiStVf4o63wWtXp9pzR+9a4qT2ZF07Jahc9jlyLa0qV3H8WJWcMUFzgTLx35pJHmuWx3EG4pwbd3TXdk0na+a6IiZc+ecMPpIex3CtrVJ7PW04PvXO8dVM2I8Ov8Wt/eg43x35b0d2DmmSarNPYVr+LsRbVPD1Xkyk0n2yV24a58uTLOGBxFedVilkT3QQ4laLGbgXWJVqjdQSpjl+b28Dgey0CPJYEnITzXfhFQ557kUjFcrZWI6mi9611HV5PNbKvLKDabdMy1URwzCjR8TKzXVc1YDwELCofhrt7turGh8FkNIY11R252KDHac9+53hoo1wN0SeSX1gbmLdHOMylOcW1QBqSs58jMILqjjycsa4q5Oy1ZVc9VRaAe0VhloJk6lWxgKcsqwAYTUfo0bJNOk2qczjlb4Jl1VYGNpsPYV5/wpOUKvbr5S/tfi/BabGcWpYZaOrEhrho0eayriq2hRc+o4NYzXVfmPFXEJxi6LWaUWnQeK69WuZmJcW3ZERLVYjf1cQun1apkuMrFUJEaboZXpxFRTy5m5tFteHsbr4DiVtfW5cK9u8PaQeXNapW0wVKHpj0YcdW/SFwhY4nRdNY0h1jSdWuAXThxdBPNfHHog9Ij8Kx6tw9cVot7qXUy46NdEABfY/MAyC2Y8CFWU2srmeJ/437l0y5bicn5U3zCglqBslVNymO0alEgt13RBR2SjzTXeSXzKiwo7ra8M/jKy1Dt1t+GfxlZQtbfjulLfsmJdRCy0qpuE1LqgABAtSFFERJT0t+yY9A4aIgtqjgiAhLcdUEcOyUh6alO1cgBCRqiQndAJ7wX5/jf5Sre1foB74X5/jX5Sre1E017h2Slph3hARBQ8FP2QHuprgEs7IeSiNEs7ph2SzuhQXDQpdRnZTTshJkaomyHJNTuhOfulkTuiS/moPnJpA2QEAIFO3VQrO6pEWW9iEiGhOdsgcAQiLKS3DVNIhKO6IKO4VwrcBKpFwQhc2QjQOmEVooiEJA57I991C0ERCm0t3wnftoVHWtTRpMhdiYLmx3V+Z03uo1m1AYc3mu/wu7F9ZUqjToREeCktmwhO6ZlCEt12RHkCkInCEA3KSUsjRUzvIlGAZlVD0w+59/zN2H6+t9rF9aDZfJf3PzTocsvKrWP1sX1oNgtRpOKT/oyr7ivBPpQZ/1l8TH/APc6/wBoXvXxRrhlb2BeDPSeP+sniX/Eq/2hUyHJtG3sCZlhVG3sCLdUhaBt2VqgValEoASmtZooxoTMqFJTbBTgOaU0QU0bIUj9Gld1wlrhTVwjz2Su84R/JTUQ34Omym5QtMogFC1oZbsrZLjCLQwrAy6hSWIAjkrUEnmiyFBdMTumxCAeSMbISsbprUobpjXQiozqiZ4IRqip96EFtamZVQYQrnWEFgQja4oYRNaUWGArbLTKsCAjAlES12NWHyuzfUIOZu0LlssaLv4DhlcJYRBC47FbX5HcvES0nSEQweSZS7qEidtEbBlCAiYTWuIEpYbm0TAwxCB0jxVjdLAPkmNaRCLHU02YASmnLCZMgIg1rjCaxxlJams1dCINlNboUoBNG6BzVeYtcI1PIKm81n4JafLrwSIaztGeaDosBs/k9mHkQ9xkhbSUtrckAd2NAjRNGM2CNveS2ORh3aUJNBgookSgBko80NUpHSMkJ2ZIpOhNDpQNpPMEpoeSJSGdlqY0wEDGu1T2uAG6xgUQcQCfBBktcC4fuX5l6RHSKOjzo6xGuyoGYhctLLdg3zcvqX6PHbALsrTqXDkvh30z+kQ4/wAZ0sEt6ofa2E5nNO7wY/crR3Rb50xC8feXD6r3Fz3GXTzWKrjVUd1dVFFFEEBgq51VKIDZULXA66GV+9dDPSwXU2YHiVYyBFCoTqPJfgYMJ9rWdb1hWY5zHt1aW7grLZrjOO7XDZOEvvGzxduI0BZXbvwrR2H/AGJNxWqUpoXQOcatqciPBfhHRn0q0cTpUcPxarkuWQ1lZx3HtX60MYdcNbTqGWjVr/ELxNmmcL7Paw3RnEd3RWd2KTg5p2XTWGMNNIDY+S4G2uAAHT2SYW1sboh8SAuOcb8urHJ+m4VibXsyzPtW+tb0Nc1fmWH4p1TgZgLr8MxAXVGS4EfYuTLCHRjlTuqN0C0EEEeSzad8GgZTC4Owxd1lfdVUfNN5gO3AW9F9IcM0gGQfFcsxUujGbbfFXNvbJ9ImTGi0WEV3ClVoVTmgwJT/AJUagMHZYdxUZQqsqTlDjqspi2szTYUq+RpbPZPJIo2lvTuDVDQSeR2WM+oQYG3ili4LSA4wqziYzLa1mUn6hoBmZCdd3gNoG6TstMLwh3OFH18/OFSY7NIkOcdYCRoCmY5clmHUWM0FTQwsbMBuUm6qGs2i06tYZKzpe2x60Nt2MGgasO5q/gqh27KGtWk6bLDxCuBavdMaRC1jG2dtaKoZhhf7VpGMNxw9cCe80lZN/dCjghbJzAE+1YVlUH3jY3WS06D2LbHFnlLVW1Xq+DLoO1yBw9mi4q3uXHokunOMQ15B9xK3GJ4uLPgDFe1Di57W+1ciys6l0NPDz2nhzR5mIXfqxhxbMnMXmImrwxa25MhjgYQYliBvLWzZpNJoH2/5rT/KHOt20+QRNqENHivSjDs45zR+8HloiaJplBvqd0QcA0ha12VjINFkuKzrow5p5tGyxrGmalWIiE++0qEgyI2UUvYmv6qzcR33FFdVgKDKYPLVYzqmrByG6ogvqSdgont5Fsh2nIBXZgVKzqp7oEBDU7LDkEklE9wt6QY3nqUiIlnMza69brKknZA6oAsZ1aJJS31hmABmVrjipOXY+rU00WPVf1VPrXOAY0KVKjaNJ1Sq8Ma0T2ua4Difi59291vby2i0xPit8dc5S5M9sQHinil2IudQonJSboSNyuUc6So90umSVS9LDGMYcGWU5IooorM0U2UUQbfhjGa2BYzZ31B2Stb1RUGsAxrBXpNwJxIzizhHD8SpvFQVKLJI8Y1XmKwjK4H3L7A9DjjgXWE3uAVqpc6h2qLCdwTyUTA+lwZbJ3XK8T/xpi6gGXAbEFcvxQYumKo0znGEgmU5+ySd1EgHHLogcYRv3SnGVAWTJW34Y/G1gtPzW24Yd+FrGEHQoHtlFm8kL3aIFOOUpdQyAiqAuIjRA5hG5CLQBRQmFERJT0J7qJ51hC7QIgCW8RqmIKmyBYMpbu+jmCgdoZRNAVEK1TzAQouZcFwGNflKt7V+gAS4LgMbbGJVvaiWuPeQO3TC0zKW7dESFyU7ZNckkoQCJBSy2JTYgFARMqEkkyqccolFlKpzSWwpRRRbKBzAOadlQVBAULR3IdoUt/JNe0yhyypCC1TKmuGiDKisluS3OI0hNe0oS2QhRJ5JR0KyKjdkh4IQoBEqZVeqrVFqBlUI0VqESECTuhkt5JmyoweSBT3aGQt9wnigo3L7Z/dcOz5LTZR4IqJdQe2o2A9p3UwiX6SGkOg7KAkLEw68F3ZMqZsxO/ksv61NogLxmKDJCbI5qSFCZJE5gEbG9pXl1lWzvKEU9LPufxjodsh/3lb7WL60GwXyX9z/AG/9T9mP+9rD62L60bsFqho+J/yXW9gXg10n/wA5PEv+JV/tC95eJ/yXW9gXg10n/wA5PEv+JV/tCpkOYYAQPYEbWgFDT29wRKiwi3TZVCP5qqVKRsEBMBQAhEOSAwNUYGmoVDkj5IBe2WmGru+EWn70t0XEH8WV3nCH5KYg3DWkckwKKxuiiBp8EXJECqcgJm4TCls3Cai0KaCEag2URK2ohuEI3R+ChEmN2RM0dJQs5I1KpqoAzsrGyIbIunMIwdFTWyrywismfNKNmyDkjZsiDBstbjdgLm2NQCS1bIHRWWBwynukaomHAzG/LRHIIELKxixNpdujuu1CwqbgRCJlkMMFMzjxSm7K0VOaZKaN0mlunDdAfMJg2S+YTBsgczVNYCHyQksMJmdA5qaN1jMenNfoEDy7TTddVw/bCla9ZEOOi5rC7U3t2xnIaldrRY2mwNZo0CEGVmBhXIS2okXMaQjG5Sm7pjTqgcDBRHUCEv5yY1ATdE1hCUiZugyAQQiBEJdPulEDoga0q5IcBGh0Sg6CmB2xPJRKJaPjrimlwfwfiWJ16jaQpUzlc/aTMD6l5h8TY5X4hxm9xC5dNe5qmq7ynWF9f+mxx3WwvhzD+HaJym7c51Qj80R//sviqrUdVILgAR9aviqqQhO6iiuIooogiiiiCKSoogdQrOpkOa4tIMgjdfrXR70rGi1mH4o9z6cQ2qdwvyAGFbXGZGhHNZZ6o2RTbDZOEvsSxxJlazDqNTrKR7QPktphuIMumlwPbZ81fL3BPSVe8MVxTqk3Fu4QWu10X69gnG1rjT6dzZXIDwO1QHivK29LOL1dXUY5P1dl8IA2K2NpxK/C7mjm/EOPaK/PqXEgrMObRyF2MGu0sfJHIrhy1uzk/VMXx12G3lK5D+us7giC3Zq66wx5lW3bFTOzk5fhmGcTUxSdh97NS2qaanVnmt9gnEL8IuGYfXqh9F2tGqeY8FyZa22Ox+yMxemHNhwE+axsUxMUw6m4SwiQ5cXdXjgW5SMp1zA7LMw/GWXds6hcHtDZxWHy2/O3VWmOsLRQqETycpeYl8le0x1jfELj7m1rUBmaTUb4goaOOOtWZHPzN2yu3CrOtMZ07NuJ0bkTTqNJ5idkqpe5TGYLiLm6oXBzsqOpv8AYWEcVrtOR1x2RqNVX5S3zHfOvocJcAqdiYYO8CFwP38AEuuNvEojj1F7fx7Pip+QfMdhUxsEkAEla+5xR1xLSYauFxjjG4tKcWdv18blaBnSVdX1V1CjTZb3TBOR/NbY6GHzn6Fid4KrW0g7TYrFx7GKXDeCVH1H5auSKTBu4lcZddIlxheE/KLmyNS6doOrGi/Ornjd+J4s29xU1ndUZp0Hd2eS2jR3ZZb3Zcb4g+16P6NB7i2tePNTIdwCuYxTiCjV4Xw/B6ZI6uHOIO5Wh4k4lueIq3W3JhjdKVNugaFz9N7g4lsvqchK7deiKcme2Zl0IaGAE6DxVyDsZWtoGq4dZWrCkzlTPNZVCqHd0acl0TFKHEydFWpcNCrbzRjdQmPJ9Gv1JMBA5+d+aZ8kESjYxGgW0yXSVk9lrIke1Y9R+VYtWu7ks4nkjkz2PbRzPJnyWvr3JfOukoTVcWydkkNc4kgw3mt8MWWWSOeZAOxSbq9o4fSNS4cKY5FxWsxjiS3woOFN4qVgNGrhMTxm4xWsXVXkNPzeS7MNduLZtrs2XEHFNbFHmmxxbR8ua518HXn4KByE6ldeOMYuPLK0UUUV1EUUUQRRRRBYjmYXf9C/Fx4M47wq+FR4pOqZKoG2q/P40lOtq5oPa8TmaZBHIqZ8D1Ptbhlza21yxxyPp5tec6rmeKv40xct6PHGo4v6NLNr6ue7s/wAFVnc6yPqIXU8V/wAcb/ZCxkaVzgRoUomEZILDCUQQ3XdAL3A80s81bt0J2QL5rc8MgdZW9i03Nbjhn8ZWQb2EL9kxLqIFoKhGiNKqbhAs7hWoogTU7yp2yJ6E91ACF+yJC/ZQEO396F6J2/vQvUrgVPBICtXyQLbuFwON/lKt7V347wXAY3+U63tRWWvcdEo7pj+aBEAIJ5JJaQToslKfuUTBJ2SyYJTDslO5osCQFJCE7qIIgqatRoHbIY+SX7hDOqY7dK+ciZ8gcqAJVuVsKIKegTnNSiIKCiJSnsTuSWd0I8lZQryKc0SNCcnkoQIRhA7mjMpwBKrKJVjvKO7yCi0KoRKIN1wliIpVn21TuP5nkuwyjkNOS/NKVU29bMzQg6r9Aw+9+V21KoPnBBlEN5hQBs6BR26g3QXlVMaMyIHVRvfQelH3P8f9UNp+vrfaxfWTdl8n/c//AOaC0/XVvtYvrAbLVRouJvyXX9y8Hek7+cjiX/Eq/wBoXvDxRphVXzheEXScz/rI4l0/1lX+0KmSzlG7D2BEHZSmMYI1HIKOpgxAVEqy5giaxRgIIHJPYApXxLyImiITYCrKPBDJYCiog8lbQZRQwdwruuEvyRS9q4UNhq73hMD71M8ig3eVEGaImat1VygGIIRHuqt1DKCmd5Pbt7kumzUJ0AII1NDJEoABCaw9kILY2AUcIZVjdBcImd5CN0Q02QGiGyEI2CUFjdGNlMo8FaKyiYzZLTGbIgRRxm0QwmUhqiYazG7L5XaFw7zVybQRIOhC/QCxrgWkaFcdi9mbS8dpDTsiZYzdlajBJTMg8EVExNG6U3dNG6A+YTAJAQAbIgSCgdTbBCdCVJEK8x8UDExjiAI3QN1WXh9sbi7YwCWndB0nDtuaFI1XiC7ULcscYI5brHotDGimBowQshuyAgYMpre2lI6ZIci5oEK27oJRMRQ4bprUlXmI5oHqIJMbom6lFoNY9MmVjjRMY/Qaok0Ogq31W0mGo92RjAXOPlCEETJ2AlcT0y8ZU+DejnFr01G0a9Sn1dAH5zjy+AKmPKJfEXpHcaHjTpLv69OoX21CKDDyJb/+q/KXLNxW8qXV1We9wcarzVJHid1grRVFFFEEUUUQRRRRBFFYAKIMUxFougKJgp+SmTxCtxRYQJCybLEK+H3Aq21U0njmCk5fJUWSE4nJ+kcPdKNWkGUb4TGmcLv8O4ltryjNOu10+a+d5c0EaQVm2GL3eHvDqNQt8guTb0/J24730MLilWezM/I06ZhyK21Su+hR6muesoxLK41LSvxDCukJ4LWXEjzC7jCuOKVem0OeHs5SuDLp5js6sN/d+iYRxjXsGto1Xm4twdKp3XUWfE9leN0rMpu81+WMxS1r1MzaoaT82NFlMrUj2mu1/qrly1U7o22/Y7XGjSZ+DrsqD83Muc4k4guWVyTSNNh2c3muTw69oMIFeq+nUOgLToFs6zcQoZatC4p4hQIksduAuadfdrOdwW7iSoQTOvKStbccaXVu6SzOyYgFa7Gbi3uBUfTYaNwDBYdlzd1fXdJsGkS4c27LbHU58s67uixHjBt60gUixxC0xxmnQdnN1UpHyK5i4vbi4qdp2Ucwlw7xXTjpxZ/OydFV4xu6Dv4PdF3tWNdcSvxNkX1u2vVHdeNwtLknVWAQCPHdX+Xiz+Zk3tlxri1lR+TU6oq0pkU6vL2LDxTGa+MVA64pU6VQcmLXQ7QcgmBpOqcPYuZ7yoGD/mjpOJd2XMahylTJrMJVDJIpNIL3dafBZNK7MABuVvIeC1mRwdLBqnU21XEGo8sCiYtMTTb0qnWAlHLR3tlhU7kU25WNzeas1S4S/ZU4+y3L3ZD7prNtVDcOqN7OiwH3DAYDdfFWbohnaEDxV8YyOeLINXMo5kNnNA81qr7HrPDWEvqhzvBq5bFeOKtyHU7duRnI810Y6WGW6HXX2MWeHtzPrh0fNBXH47xpWuiadsOrp/neK5ytcPuHE1HFxOqVDuS68NNd3Fnt5LNZz3OLnFxd4oVcEBSF0cXPYFEzIPBV1ZSpguAKIjTKosIUdy1KK9I31VKEoooogitpIkAxI1VKIPov0P8AjL70cUXOE1XNZRvWgguPzhoF9RcTk07wZjMCQvPXgfGzw3xFh2Jhzg62rNqHKdSPBffV9iFLGrDDL+k/My4oMdr/AFgDHulVkYiB+xRO0SyZVZAZoQvdIVvEFA5QBdsVtOGO/WWrd3Stpwx36yDoWDK0pZMlGSchSxsgo7oHjRG7dA/ZAhu6tU3dU4kItAHoEbtkCJUd0D9kbkp8lAs7j2ooUyoXGEAuGiWj3QndFAnvBfn+N/lKt7V+hAAwuAxwD761Qg1h2QwmEJTkAv3QDco3oDooTBT90Dh2SmPSjupWJ8VITC0RshgIFoS2UxwAUGyKFFiUWarIeUpFoY7mqk16CAjTEKXVToCTVBJKEllswqyKxKuUUAWQFUBGpAQKhA8ZhCvXzQyQUCxThTq0bsxVQ5ABZAQphBhDlKBblvuFb80qhoOMB2y0hZKKjVNtVZUboWFB+jdWW6TsiyaBJw66be2VOqzV0dpZRc1xEfBAvJClLvJsAq2MbOyD0k9AD+aC0/X1vtYvrAbL5P8AQA/mgtP19b7WL6wGy1UaHij8lVPcvCbpM16R+Jf8Sr/aF7s8Ua4XU9y8J+ksf9ZHEv8AiVf7QsspXx7uXjaPAKxKYGaCfAKwwFRHhpUBa2YTA2FYEK4UpTKpl81YMq41QUG+aY1nOVQYQUYGiKzEUm7Su74Tb/opvtXCRlaZXecJa4S0oo3jdAoqBVoIjDUI3TBsgNrdFeVWNArAkII3VMboELWEJgbogpW3dUdFbTJ2QMa2UWVC12qNBEbTAQIhsgYHkohsgYQNwmEggQiEaJICaGRzS2d4JyFIia7KVUKwwoD7wA281ruILH5VaGo2c7NdOa2TQicA9padjoZRLgaR7QB0Kcm4lbfI7wtjvO0I2SkRS27po3S2tTQIKFGDZW0SdUIKJoJ2Qo7TKrAlBqAmU9UKMzBrQefgul4btC2maxHe115LQWNsbm6Y0aidV21vS+T0hTbEAaIUewQnM2SGGCBzTmu5IDRM3lBmRMciLMRtMIAZVhpB3RB2YSiEHmk6khG0GEWo0HkmsjxWNqExj0DGulGG+aWxNGyQSvcR46L5N9NvjNr6+FcO0jIaPlFQzq1wEfvX1iajKNN9V5gUxm15Lzh6euLKnFnSLity45qdOqadPXlr/krRCr85c8uJ81SghRXEUUUQRRRRBFFFFP6D7SOsgtB9q2ZoUye4Fq7T8atuujXEU59kzEgFCmPmBWKVMfMCJRbVDDlIerZ+aFOqZ+aESiVCvKSn21N3zAEitZNDezosxUQT7EqGkZzDUvpOYSDsUVC8r2j/AMG8thbJ1JjtwsarYh5JB08lz567b4bW3w3jOrSc1tdoc3mRuupw7i2hctAZXNI+BK/NaluabtAUID2a6z5Lky0RP6dmG6Y/b9nt8XfqBVFUHlKyrbHLq0JNFz6M7kO3X4vb4rc2hmnVcPetpb8Z3dKA8dZHMndcs9P/AIdPz/8AL9Yr4y+7ZkqtD3nXON1i1sQqMpmm0x7Vw1vxzTIitSyexZlPiuwqnvFvPVZTqmGnzYmG2czM5znAE+KHJOyxhj+H1BpWAPgTCNuLWh7txTHteFHy8oR8yDurVikSq+WUPpG/7wQm9oj+npjyLwo4yvygzqiB5o2MJCxxiVs09uvT/wB8IX4xZM1Nyxo8nAqayOUMsgj5soZ8g32rW1OIrFhkXEwsWrxnZ0uTqnsCcMslZ2RDfPdppp7FXfYMxJ8ly1xxwyPwVtB81rq/GV1UBDWhnsWsapUnbDuy/KIAy+crFrXlvRk1boCOQIX55cY5eXEh1Vx96wy57zJJPtK2x0+7Gd36dzecY2tsHNot613Ilc7iHE95euOV5ps8GrUhjjoAdU6jZvfuYC6cdUezDLbBNRznmXOLj5o6NB1TUCVmss2MPinhoaOyIXRjhDkz3ezHo2rQDIkpvUU+bAmKLfjDm5zPcHUUvzAp1FP80I1FaMYTyn3D1bPzQq6mn+YEaitxj2RykHUUz8wIDSpjZgTkLmyoyxikxlNtTcQKhAACVum3P40pQ3Xnz5d8eEUUUVUoooogJlQsdI3X2B0AcW+sfAdK0uKxqXNi4mOeWdB7l8er9o9GjiIYVxWbJz+xdtdpOmgUSPqZztEJdAROaTPJA7ZZftMAc6d0AcHGFbwUoSDKlMjcRstrwyAK1VviFpXFbjhgE3NT2Iq6E9wpbfBGXaEIAIkoAe8goC4kK3mSgJhAEQUL0ZEwgei0FvcqGoUdqoNAhKESEsiCmTySqjoOyhCE6JZbKLNPJUpWKIhCRpKaWEpR00RRGGV+fYy4uxaqu/DTmC4LGWxidX2os1x3QOamOblKAiUKKfuhOqY5pJQZSgW5o8UrJJTnsJIiFTmwAiSC3l4qOZHNEdwo7VBjiXbqRCa5oCAhEUBwlKLU5wQFhRJTmaboMnmE5wkEIOq8yi+ICyEpzZTyJS3NMIsxnt1Q5fanFkqnNhEVBZbHNVCM6hDlQqAZAryBWry6ShUFPbrohypxEoXiAs5mbKgot0Q5UTj5IZ8lFyVCZUBGp00TYULQBKtEqzDdcK4h1FyaLjo7UBdW0AvJiCV+d06pt6jKrDDgV32HXgvLWnU+dEEK0+FWSRCsGHgKyDGygbLwVncj0i9ALs9ENp+trH62L6wGwXyf6An80Np+srfaxfWA2C6IUaHib8l1PcvCjpLMdJHEv+JV/tC91+JvyXU9y8Kukxs9I3En+JV/tCzyXx8uaBkCNdAiG6pgge4IlS2qxuiGqBGxOQNoAUiXGNlETFPITdEARyQt7xTZ0Ucgt3aaYC7zhEH70tEc1wrNiu94S/JbfanJXi3DWnwKOBzCIbK8kqeRxCAJRkCNFGsREQrQpK4OVE0FT5qNqkWEQ2QohsqzNC4lWGwqG6Pkq8hbW6hNhqBqJOQsNBRBoVNRDcq4othwRDZR3eCs7BSLYDmGicgbyRoDGyIbIAmM5ILAhWRIVnkqQazHrD5RbtqNbLqeshc1O/luu6cwVKTmnYhcbiNt8kung90lAtmyZKW1GO8gICSE1um6BneCY7dBcEjRMpbTyKEGASm2lB1etSYOZQdBwzaRNZwkldCNljW1JlrSDGrJ2QRujgU1pBd7kqUdLvH2Ig1E0wdUKiFHtKPMEoHRENkVMDhKY1wI3SETN0Wg0mQibogB1RIk1jx4pocNBOsLFanU4eC06HYFLpWXGdM3FVPhHo6xi+LsrzRLGunadB9a83cTrOuLl9Wo4mo9xc+fFfX3pm8UfJMJwjA6L5ZcVJrDxAMr44qOzuLjuTqrwgKiiisIooogiiiiCKKKKf0HWn41bdai0/Grbrr1RcOXb5RRRRb8WEoooonFVFFFE4opJUGp3hRRTSfCi2Xa6hA6i08kxRV4wvGUww3WTSkvsXfNEhZ6IbLPLXDSNktU62qNiQUBpubvK25drESoWNIktWfyoXjbP7afL5q5DTz+C23Vt/NQOt2O+aFX5UJ+dDW9dU/Pd8VfWEjV5lbD5KzwU+Ss8E+St86PdrS7zJVanmtn8mYOSttvTnZPko+c1YB8EQpPdsCtp8npjYaomty/NU/Jj9o+bfhqxa1ObSnNw5xAMwfBbDM3wU9ivGqJVnZLDp2Ed4pos2DWZT1Fr8uGc5yFrGsGg1U7XjCJRWjGIUmZlUqayrUSMYgiUUUUSkIooorRFIRRRRBFRVqHZRl4TDT3P44pWxTbn8cfaluXmz5ejHhSiiiqlFFFEEG633B2LuwLiKxvKbspZUbPsO60KJjsuo73JB6CYffMxHDbO4Y4ObUYHSOYhNf56LgOgvH6eN9H9pTz56tqRSeT7F37ojQyFj+0wU5BCN26E7KUyU5bjhdwFzUM7Bad2/vW14Y/HV0VdDMyqkQVG90oUC3boXI37oHIBQPRoHotBcKkaE7oB5oHt7XkmIamwQostEKoRKIkCS/vlOSX98oikpxmE7rgsdhuKVROs7Lu9iHLg8d1xWoUGvqCdkvnEFOS/nKszS0RZZkcigJ12TXc0o7qOS3ELjqhOvJE7dUo5HEpzPJAZHIrIOyVUU8jiU7Xkgg+BTVTtlHI4kuOuyonyVu3VKeRxLIM7KoTTshUckxFFQgcDqmoTup5JY+U+Coid0926Sd1HIDlCqGojshTkA7KhjLopkU2TkAUiVZ3VKADmIciadkKgBChBjZGopiaRMWQ6mXHYxC6DhS+NJ5p1XZdNAVpldOq6hVY9vIqbRxfoxeYAjdRgOZY+H3IvLSm/mAspneVTi9H/QEaf/pDZ6f0lb7WL6vGwXyp6An80Vn+srfaxfVY2C6cfDFoeJvyXU9y8LOk3+cXiP8AxKv9oXurxOP9GP8AYvCzpLAPSLxJ/iVX7Vnkvj5c0zuj2BFCpg5JgaI2WTUEI2hXkHgrAhBIUUUQW1G0SULBJKexoGqBbmQ0rvuEWf6Jb7Vwztiu84R/I9PzKDdQooiA0QU3dEpEK2CTqrxLKUb3gmKg0DkrTkIjaJCoAImk7clEzaYixNCtwlWFYElVTxUxsI1AigIcUajQNCOAr8jiJneVnvoW6FHA0TkcRjZWo0bIoCtE2rMUpu6aN0AajbySZoE7cK+Sp24RASFXkDZsFquILTrrYvYJIW2AhphLdTDmlpEtPJOQ4oIhsjvrZ9pdvaZynuoRoFcEx0FMLpCTBkQm0x4oGjZdDwxbB03FVsZdloLZhuKzWMGs6rt7S3FvaspGCXBA9m6YqDQEQGiChunUt0uEdM6oGO7pUbuoeSsCEFt3TRulN3TA6CitGHko3dQOB3UkckSJG1KlMY5EjTKUOMTGnaPl/wDAlrDxfEaeEYPiF7UOVtOkZPsn/NKtEvhf0puJXcR9KN6ynUDre3aKLddOzp+5fjJMrdcXYk7F+I8RuXvL+suKjgT4FxIWlO60jsqiiiikRRRRBFFFEEUUUU/oOtPxq261Fp+NW3XZp8OXb5RRRRdEzTFFFBv4qOIHL/1KnKFaRRCTl30VgzqDIUxlaYi4taiigEneFaeyloojFF0TAhC5p5R/vKJlaImVQoe6hzKdYNoJ96rlfstVLarQyD8361JHh9ar39keewlEM+X/AKkbWzy/9Stf+DipRQ03t3AA/tf+yryO/IBWi5mkcJWohIO5Gu0NcrEOBI1A013lUjO0TjXlaiiimpkpIUCiieCJpFFFbRmMRMq0Ta/6UoiI0JEgbQ5v75S3Oy8lGOUZWice9CUQmoGkB0jNsW6oc5nWPjCTlU1KeEmKKswa0yCR4t1KgcCIykHzOqmJie0SicZxi5WoqOykKVVqKKIIodlORQ8yoy8Jhqbn8cfaluTLn8cUrcrzZ8vRjwiiiiqlFFFEEUUUQfQ3oucQF1ziWEPeG03AV2g83D/9V9Cu2Xxl0M4/94uO7Bx0p1n5D5r7MLg97SO64SssorumC3boTsiclqnJIHb+9bnhr8fU9i0zt/etzw1+PqexOSKbzOhcZlMyN8EJaPBXKK5lLO6yC0DkkuAlCgIHppASTq5EwpQ91R2iGTCJUhqbBEhqbBACiiiCQser3inSluEkygUzdcHjX5Tq+1d2NCuExv8AKlVVmaTTCI0Sn7prhAKWdVWZteIoCAjUo3aShlVSAhC5NIlARqgW7ulLq91OcBlKTUQANlFDoPcoNkAvCUd05wkJZAlACkIiNEKAH80MIzqlOmTugjhqhcFakSgS/dDCY8BDAQC7b3JTmyE1SNECGiFHJjm66Kmtk6hAtSEZaAqgIBhSEUBU4QEFQqIB08VUqjJQb/ha/AqOtnmG7BdZAa5sL82oVnW1VtRpgtMr9Aw66ZeW9Ko06xqg9J/QJ/mjs/1lb7WL6vGwXyj6BH80dl+sq/8AKvq1mrG+xdMOdpOKPya/2FeF3SS2ekXiT/Eav2r3S4pEYa/2FeF3SV2ekTiT/Eav2rPJfHy5tjd/aUY0VM295VrJqhVaq0YEhAskg7JraYLQZQlslNb3QgoUwOaMGFSsCUEmWErveER/ommPArgoysK73hH8lM9qDeZUbWSBqhRtOkIJ1fmrDcpVqIzmEUUVgShUjY3M1Qbq29kQqHeRMQYNlbd1Q2Vt3RcStri4wqVsYQZQGGwrUVxKCDdNa3NCBrCU1ggoCDYVqKtVeJUmBh08gijVA2U0CQkyipURJCYG6IQ0oxoFQqVgokI3RIVLT49aGtRbVDdW+C5xpIEDbzXc1aYq0HsOoIXJX1n8kushIg6grS4KkhspjXNjzAlAD5T7E+nSFR7GNHacYU3BUtzwzaZy+sQukYPOVi2Nr8ktGMbE81lsS4Kk0bK5hCHSrS0UIGUbTBQNRAwpDM5Kmc+SDMrAlA0FXMmVQKsDmgOYhG1LLoIRsMhAR1UGiimqBoeYX5x6QHEFPAOi7FXvdlfXIpN94P8Akv0UbL5s9MzidtthGE4PqS94ruA2IEhWx8qy+Q69QOLYGoAlJRVXZnkoVdCKKKIIooogiiiiCKKKKf0HWn41bdai0/Grbrs0+HLt8ooInVRTddHafLCWx4fwapj+PYdhtF4pPu6nVh5E5TK+ksR9BnG7C5FCpj1JtQsDwHU28xI5L8C6LiR0h8ONP/ah/wAQXqRxtbj1mqzLuxT3dyyAr471br8+jyrF7nQdLjt8viDH/QyxLA8Du8QqY9SqfJ6ZeWQ3WF84vpOpAgkGHFvwML0y6Q2NHBOLgD+hdrz2XmhdsBr1dTPWO/4iur0frc+rxvKD1DpsdHaCS6RKdQpOqglpiIn3kD96SWlo1WVZgGlVJ3GQj/favpMo4YTMvFwxicop9P2voLY5W4XwjGKmP06LcRpmrTpw06QD+9YlX0H8YpUX1HY9TAaNPwI/yX2TSAPRLwSDLh8knXlo1aG/ptfZV2lo0avzvP1jdj1E4XUPrdfQYZauU+XmJj+CvwLFr6xc8PdavLXFfv8A0d+hxjHHvRtY8W0sXZbWtzUfTDHMaYgN8vNfivHjY4s4iMZiahJ95XoD0Btn0VMBzloy31ZxGXllpr6Dqeq3a+njZjPeXm6unwy2zjMvnr/+SDGDtxBR/ZN/yRN9B7GSdcfpx5UR/kvp+2YwtzO6vfcCAsyhTpVWghggjeF8x936rH8nsY+n6ph8rf8A8juLfp9n7Ef5Im+g5i//APcDP2I/yX1U6hTLT2Al06TDBDNJiVWPWepnxKft+uPL5cqeg3itOk+oeIGvytLsooiSInwXzPimEnD8TxGxqv7VtUczOWxMOI29y9QKjabbW5IpjMGODSNxAO68zuJ+3xdj0n+nqa/+cr6D07r92+Mpzh5PU9JhqyrGX73j3ooWD+gPAeMsHrPfid1SFWtTLpE5c2gXzLUpPt69RjtKjXFr2nkV6g9HtMVfR94BY8Nex1u0ZXDTWmvjP0mehypwTjtXHLKi44ZeuzPDRo1x1/zWvSdfe6deU+FNvTXrjKIfhkKIWzIk7iQiX0+OcZRbwZ7TSKKKi6DsrT3VEBPPQan2J+H2dS9uqVJjHZ3mGgCSSdvrWI4l4LRuQfsX1p6GPQRQ40xepx3jLS3B8II+TMeNK9YaZYPIZp9y4eq6jHpdc5ZTUu7Roy3zGMQwrr0T7XhDoQueJOIC8Y++gbmlRFQgU2xoYn7V8uVCHMpujVzQfqlem3pLXjsR6MMfrGGh1u4AD5oA0aPJeYrtaFLX5g+xed6X1U9VymfDs63p8ennGI8u06IMO4YxHj3C7bjDMMCrFoqvpvLMgOkyF6PWX3OroWxfC7a9sLi6rULhvWMc26qEZSARz815l8C8H4rxtxFSwbCLerc3d04UxTpCcmo1PkvXDoIwzGeA+GcLwHFrg1KzKApntSGkAaLz/Wepz6eLwzb9DpjblUvyHpB+569FnDnCOKYhZvuql3b0S+mBcvJJidiV8EYv0NcW4GXmtgN4LXrDFanRdUgcttYXr70jYrVteEsVqAAuZbnV2oOi86sJ9M/pDsL99RlhZ3lsx7m5HtnQH2LP0fqOo6iLy7teu1atX7fNmJ4ZXwyv1FehWtq2+S4YWEjxgrD+dlOjvzSN19hu6eOi3pfq/IOPeDm4NfVRlOLiizMCfZyX5h0y+jbV4HszjvDd+OIuF68PbWoS7qGn87novpI2zjNZPHnCMovF+GwPFUhkT3tI08/JEvQx7xbjmKlFURKtU7QEpl4I8tRc/jXJQ3TbnWoSlDdebPl6MeEUUUVUoooogiiiiDPwW+dh+KWly3V9Kq1zQfavujhu9++GC4fcSCX0xmj2L4JYcpnny9q+w+gfGDinAVDrH56lLQidRqQs8/CYfoZII96UmvaGkga6nVLIhYLFu/etzwxrVqk8gtP84e1bjhzSpWhE1LfZkJdqrGyB2krVCnvIKW4q3u1QTKkQuMJcaymFuiHKgB4KCE9wEJZ9igBCB2qY4oMpPglwmpARCpEQdlWU+SXBUhyoHNiUwmEDtVTkVJXVjXVcHjrIxOqV345rgse/KVX2qF48Na7YoMqYdQqyqElPagypr2oCIQCRASzumd4IC3VALtik1GwE9w0S3tzBAg6qDRXlUOhQUdks7ph2SzqUFHVLJhGTCAiUFKoRZVSAHCShIhG7dCRKAC2VXV+aMiFSDHUV5VSCKKKIBc3RBCapAQAGyJQESmd0QgQAWwqyo3IW9owghAjXZb7hS9FOv8nqOgO2Wj6slMok0qwqNMPGxQesPoEADoksAedSt/yj96+rmiGgeS+R/uelyLzoXw+sZP4Ws362L63Z3QunFztNxV+Tn+xeF3SYI6ROJP8AEav2r3R4q/JdX2Lww6Tv5xOJf8Qqfas8l8fLm2ggK4Vjcq1hLUB0RtIhUdUTGKYEynwRt0bqrQzJhSCHa21RNaZ2V0xlBTG7oFvacp0XecJA/elhjmuGqdwrvOEvyOxBusp8ETQQiB0UQRSYUVgSUFAyUbAQVAwgo0EhVlM7IxsoggRNB8FQ3TAdEAwUxohUN0SCIhshRA6IGMMSjBSm7pg2QFIVoRuiQE0JoMBA3ZEd0BtMokDNiilBY3RIRuiQW0ZWnmtRj1j1tuKsQ4FbkbKn021aTmPEh2yDiqYLSTEgDQrdcPWQrk1niI2WvubJ1veGme646LqsOthbWrWjnqgyWkh0ck5iUN01iAmmCjBBSkbCrY+VcjGq1JCkhaKImsBSgRIT2ESgrqimNENAUkKSEFO3TKZgJbjqjadEDJCiEHVEoWjwIHUDnsviH0tuIRifSK60BzCyYKX1T+9fbhMAv8GOf8AvOLpixZ+M9JGN3LzIdXIHuAH7lfHyycUeSiiiuIooogiiiiCKKKIIooop/QdafjVt1qLT8atuuzT4cu3yinMe0KKHZdEsXTdGB/6xuHDy+Vj7QvU7jfTiWr+qp/8A4mryv6MjHSDw3/ex/wAQXqbx0/8A6TVP1VP/APE1fnfxH+cPp/S/LgukMf8AQnF/1LvsXmhdkCvV/WP/AOIr0r6QarPU/FWkz+Ad9i83L23pG4rS4g9Y7SPMrq+H8uOC3qmPJguMrJtCOqqidex/xtQG1pmIqH4J1rbtbna1xe5+VoEf12r63bticfL57XpyiYl6sUXD/wCk/BAnezJ+pq0t7/Fbj+ythZ1COivgem7vNtSPqatfefxW4/s/uX5Rvxvqp/7fb6ImNM282ekEEcY480HKTcx7pW/wP0geNOG+FKXD9hetZh1B5cymR4xP2LQdIQ/6bY5/eP3rm/8ANfp2jVr2aIjP2fFZ7ssdkzj7v02j6QHGlzQu21L5rWig9wgbGDC9DLW3bT4D4YucpFa5tmvqP/PdlkleWFuJt70/+Hf9hXq0xn/VlwV/dR/wr5n1np9enXE4w9307fnszmcpaq+OW0qkGCGEyPYvhPjLp34ywTizE7O0xD8DSrOa1hG2ui+7b5n8CuP1X+a81OkP+cDG/wC8fvXP6Lo1dRnWcOr1LbnrwvF1DfST46ZIN41wc0h2nivz35ZWv7u7uq8GtVBe+PElYvzk2271X+yvtcem1ascuMPlo6jPPOOT076LwX9AnR+HjQUac+X4MJXGHCFrxtw5c4VeMFRj2HLmGx5FZHRj/MLwJ+opf/jC27YDgSSCBIjmvzLqM8seqmcPd9no1xs0w8yOkDgm84B4pvcHu2EZHl1J5G7FzhBbE6SJX3V6TfRCzjrh52K2FE/fS1Y6oYGrgOS+Fa7erqua9ppkA03TyI0X6F6d12HUYRj+4fK9X03y80QkkRAnxV+Cfa0H3VVtOmx7i6GmPHkvYzyjC5efhjyyp3PQ50VX/Szxnh/D+G0i99y9pq1Do2nSB7ZPnllemNHDcM4JwOw4Swak2nYWNMdY5ojPUGhJ8Sf3L8w9FfolHQl0c0+IcUpkcVY6zM2m4a0afl7Wifeu9B/COcXOe7XM93Mr8y9X67LdnOMeH2PQ9NGvHk4rp/qZuirHI0BoPAHuXm5Y2Zu20mwTLWgAeJ0H1r0d6eDn6K8WHjQf9i+Q/RS4HZ0hdLmBWNaiKllajrrgHYgNkfWvY9Gy4dPMuT1LDlsiX1N0TcH4D6IHQfX484ho06/GOI0gLS3503O1O/sX7X0bcSXPEWBYDi14/wDhF601y1p/Ogx9a+OPTG46uOkfj2/wq3qCrguDUjTZb0zAa/MIPwBX1N0V16lLgPgphgEWkEj+yxYeraMsunjZk5/T+oxy3zji/SOkd/XcGY03eLbb3LyQsMVrWjK7abQWdbUBkea9Z+NH06nDGNNntG2/cvJ92HmiawjTrXn613/C/fGbcfr04YxV9ynU6uNV2tcWluwBav0voV6U7no6xsYHjZdecLXxNG5oVTJYHbkT4SvzrDHm2uWmYg7rOx+h8oY7OOw9mQVByevud3T688OUfp8lq6rLDOMIntLaekR0St6OuKadzhjmvwLEx19q7kBBMT7F+SCI0X1YwN6YPRnvqFVrauMYG4NpVj3g0ED7JXynJ2cAHN7JA8Rp+5eXqynlOL386nCMoWqceyRzVjYoDuumfDCPLVXGlQhKG6dd/jnJI3Xmz5ehHhFFFFVZFFFEEUUUQQbr6H9F3FHvOJWDny0wWt+1fPLV+sejpi/yDjunbkwKzCPsVcvCYfVp23kEkg+9C5W5gpnKDpA+xC4rlnyvHkt371ueF+1UrStM7f3rdcL/AI2t7FLRvAheCrlRxGVasissk6KObCOQhcQpC3bIVbyJVSEC3uKEbK3lUNlXJbHyp26oHVE7ZAO8s10I1QzCNLcgF+pQnZGgJ1QCAuCx38pVfau/HeC/P8d/KVX2oNeooogFyU/ZNclP2QU3ZCd0TdkJ3QU7ulLhMJ0QoEvaeQS4PPdPS3d4oFnZARBlMO6CpsECiNVIRKIAQkaolEC3DVUmO3QxKADshJATHNgFJegHIfBCWkE6I86hMiUClFFEEUUUlALtUCdlCAs1QLcqp99G5mqgbBQFsqb31Dso38aEHqf9ziEdBuH/AK+t9rF9gr4/+5yfzG4f+vrfaxfYA2XTj4c7ScU/kyt7F4Z9JjJ6ReJ/7/U+1e5nFP5MrexeGvSSZ6RuJR/+41R9apmvi5sNhxRPbLQo0TJ80WX2rmhqVkhMbupk9qvLHipBwpCgRMpl2soBG6Y1U1kTOqNoQC7uld7wj+SWrhHNlpXd8IGMLbPig3WREBAhGhO6sKTG7JabTEhBaJqojRVMICUUCiAmq0I3RgaIDarQjdEgitrZKpEwmUBxBRjZUBKtBY3RIW7hMgIINkY2Qo2jshBbVatoChEIDarVN2VoDGykkmDsoNkTdQgRVsm3D2nmFmUmwB5CFTGhuoEFG3TQbILhGxCiYgiIbIUQ2QEN0wbJY3TBsgiYzZLVgkc0DxsrG6UxxPNNaNAgYNlaWXGQ2YlJpXYq1zTB1bugykTEDdXFGNFMIlr+KL373cK4zczlNK3cB7YXmdjly+8xS5r1DL31Xkn3r0K6cMW+8nRZjdzEnqy32kuAXnXdVXVKji4Q4kn46rfFgQd1FceKuArgVFZGioAnZBFETmZCQSJHhzQoIooogiiiin9B1p+NW3WotPxq267NPhy7fKKcx7QopzHtC6JYul6MRPSLw6P/ABY/4gvUvj9n/Sap+qp//iavLbov/nI4c/vY/wCIL1M6QdOJ6n6qn/8Aiavz/wCIfzh9P6X5ctUosr0yyqwVKZ3BWCcAwhglmGW5P9ZolOxXFKGE2NW8uDko0hLyeQX59T9Ifgc6jFmgzBBZ/wC6+c0Y78o5a4ezty18v5O7OBYVGmE2p/8AIP8AJDTwHCnOh2E2onxaP8lxTvSG4JaNcVYfYz/3SD6Q/BOpbiokRHZ848fNdca+ryucoUnLp58P1m5va13Z0aDgKdtQ0psbsFiYgyLO5/srIp0c+DWWIU3B9rdsFSk7xSMRJ+R3H9leXE5fNiMvd0518v8Ai81eP/5b43/eCudfuui4/wBeNsc/XT9a5xx7S/Xul/px/wCn591H90sq0bNrfH/uH/YV6u0Hx0Z8ED/wo/4F5R2hAtr8f+Hf9hXq1SEdGPA5/wDCj/hXznxB/VD2vSv7JazFHf6Nr/qf815p9JH8v8b/AF4+1ekuJuIw+t+qcvNnpGdPH+Ofrx9q4fh/+x3eq/i5lm6fQ3qf2UgaLItxpWP9Vfd7PwyfJ6v7IeoHRr/MFwD+opf/AIwtg4wVq+jdxHQJ0fa70aX/AOMLNqVCxgeYIGriV+P9XH/nyfedJ+ECrUhXpvY4BwcIIOxC+HfSb6In8H4+/GbCgPvXdul2UaMJML7qv7OtYOotP9NTbUa75pBnQLj+O+D7Tjnhu4wq7YHUq7CASO6YiV1+ndV9JtjKfEq9Xojdrl5oSTDJl3Mr6l9DDoLHG/EreLMXm34awVwqxUGlasNco8eS/JcO6DcbvOkylwhQtn17h1drQ8NMdUT2n+4SV6J2eA4d0d8H4bwhgwa23smAXD2f0lTcuPmvqvVPUo1aaw8y8PpOjyjZ/JscexepjWJVK7qYo0x2KdIbNA0/csE6U3Dx/wA1i3V5b2Fs2pUqZA+oyk0k7uc4AfatpiWG1MKrMo1e+5ufVfATGWVZZft9TFVT856dSG9GuLg7Cg4/Uvnv0EKzbTi7iS+Byuo4fI+AX0D08mOjLGHczbvk+5fMXob3wt+KsbtAYN3Z5APHsr7b0nH/AMMvnfU8+MAr0DjD8cxZ4L691V5D+svtPgKvk4U4VbtFED6gvlnhuwfYYfiNu9jXm2fleHcySvpTg++63AMCI0hroA5RC9P4h1449FjxfF/D3VZZdfljk/SOJa3WYBiYHO2Ij3LzkxHh6rkuH9WQDVqGY8wvQ3F7gOwi/wAxP4qNF81YlwaLmxeylb6Go4glW+EcOWMww+M+snptmL5jOF1BctGU6LNx22dRo0GO1yicq/WcQ4GtMABu7yvTe4atpNX5hxE91zeF7W5STDQOYX6DnpnHGXyPTdZ8/KJh+gejFcmtfcUYPUH8Eq2DnEcgS0r5lxakLLG7+3BkU7io0f7xX076N1nWtKvFmM1WZLVliaeY7ZgCvl/E6vyjGb+sdc9eo6f/ADFfKT23S/RtUxOiJC3mo4dl3sVNMqVDoun9Mv21NfvlKG6ZX/GFLG64J8vQjwiisCVZAlVWCoryzsplI3QUoigKQEFNXY9FV+3DeOcOrPMDNl+tcfELZcOVDTxywqTAbWGqiR96VTmdmGxAP1JKVQqGtY2lVrpa+k06exMC55bY+AuW14Z/GVvYtU5bXhn8ZW9iqs6EbKKDZRALt0FTYI3boKmwQLOyFEdkKCKnDRWqdsgU7ZAO8jdsgHeKC0tyM7oHIKQlslEpKAHCAuAx38p1fav0KJInVfn2Oj/SVX2qOQ15GiFEdkKi7AuQJpEpZGuiAH91LIlOLdDKCIKeAsiFSadkEBOQGEp+5TUBAJKcglrZUc2EwtjZA4Ep5CyNEMJuXxQOACBWRWRDUaEglAtSEeWFRATwBOyQ4aprp1QZZ5JyAQoXQFMvtQFplWAkyULkRYQqDSSgGJUyJnV+SJoA3UStBORSI0RoTuqkqUhRRSqojRE38Y1UjpAF+qLvUr7nL/Mbh/6+t9rF9gN2Xx/9zo06DsP/AF9b7WL7AGy68fDkaPin8l1fYvDjpJYB0icRnxxGr9q9x+KvyVV9i8Oukr+cLiI//uNX7VTY1wc405QfamN7SBrC4SPFMY2AuRpK8oQkRyTBurLZS1ILyeasS3ZFlVwlrAEyja1WGowFIHKu44Vb/oxvtXFQu24V/JjfarDeSqMq4RABWFNbm3Rt7KgbCsCUELtFTdVZbooxqAlFFEFjdHOgQtbKY0IKBMhGpAUQW0SQPFYtpiDKl9Vt6hDXN7sc1ktfBB8FyOJXHyXHhV1hp1CrY7Zgka7qyIS7Ss24tqdVuoeJ9icBJVgLZzBNVZQFaC8qIGBCobK90BsMyo5RohRyA27K1TdlaA26o2thCxqYNAgJqsGFTVaAxqiZvCEaD3K2O1lBauYVIgwkSgjXHMAmBxmEAYQ6UUaoClWhRjVBbHBOa7TRLZTCYBBACM7km9ri3odYdCNlp+HK7ri7rvPM/vQcR3uciiydN0HChy1Kh5AfvUSvHh1LdHlGgB1lFmU4kvyn0pMQZb9E93ScYNSGgeJzBfBd0RUru932L7D9M7FH2/C2D2jP6e5MxtAY4r46c7M+SN9F0YsJWygXCdQ386ELmhrfOYIX1J6Mno2YJ018G41Uu677S/ogtoV82gI8R7VreOfQh484funusbUYra5obWpuAn4lebl6r0Wrb8nbsrJ6WPQbtmuNmEW+axqYIPuWxwnCK+K3LLazpuuK9RwbTYwauPgAv2PAvRC6RMWvGUX4M+1DnQX1Ht0+BX196PnogYZ0YVqGLY26niWNNcH0pbIonyXn+o/EHp/QYc/mRLu6X0bqt898Xx7059CR6I+EeFnXTP8ASF41zqpPKAP81+HuaJK9BPuhOB/LOFMFvxTAFB5ZmA/O2+xefj25Xkea7PSOvx9S6SOoxcnqXST0e/5YCooRBUXsvKRRRRT+g60/GrbrUWn41bddmnw5dvlFOY9oUUG49o+1dEsXTdFpnpH4cP8A4sf8QXqZx+Z4lqk/RU/+ABeWXRf/ADi8O/3sf8QXqTx+SOJKo/7un/wBfn/xD+cPpvS/L826SWZOB8aDTH8HefHkvNao0PqVHESS93MjmvS3pLZPA+NGR/Fn/ZP7l5pu0L/7TvtXV6DjE6+7P1PKccuwQxhBGT/1H/NZFlTZTNQtZrDdyT89qQ1ZNoCetPgGn/1tX1WzDGI8PD155c47vVHDBHRbwTpINpEeEAf5rFxDWzrebVssOpf9U3A7/wDwjvsatfiDP4DXP5rV+V9REfVTH+X3GvvoeanSD2eNse8rjL9a5x+hBXR9IWvG2Pedz+9c4/kv1Ppv6cf+nw/Uf3SyrUTb3x/8O/7CvV1pA6MOBx4Wo/4F5R2p/gt9/d3/AGFeqjXkdGnBPP8AgoH/AKF818Qf1Q9j0v8AOWrxYD72XBnaiT8ZXmr0ignjzGyPpx9q9I8YqH71XOh/EH6l5sceOdU44xp071ifgVxeg9snb6n3xaILIth2Kv8AZWOFkW34ur5NX3OX45PldX5w9POjtuXoD6PD/wBzS/8AxhOvu1YVGcnM1PgJBS+j5uX0f+jsnY0aX/4wiu6gNo8DfIRB2K/Kt8RPUzE+77npprW4LoX6W2cXYvivAeOV2nFLWs6rh1YmC9pJGST4Boj2ld4XVKVXJUY6k5ktc13zR5rz0404iveGumC7xSwqvpXNpcB9PIY2cdPqX390e8eWPTNwLacV2obSxJlNrcQtmay9o70eGnNdvW9DGOrHPCHPq6icspwmW/wc2GDV6mIU7Kk7F6jTTbdlvbY07gR5IW0de3Ie92p8fakUu04ZTmPh4LiemfpTtOjXgu4uXvm/rNLaNMd6fH2LyNOO3qdmOOfd6OeWOnCcpcX00dJdtX424V4Vw+qwv+/Fm2u5h1B65ui+oukwNPFFMDs/wdug25Ly+6P8Xucf6T+H8TvKhqXNxjlpUe4nn1rdl6edJZjimnB0FuJ+pex6nojpccMIed0m6dmUzMvx7p0pNqdF+OSSMlq8j4L4U6GOKvUnj3CcQdUy0KjQ2rm2AhfdPTdUB6MMf/ur15uvqAspxIAYIjlovY9FudM24PVKnOIl9x8RYG20xyvfWZFTDMRirnbsDvC/U+GqbbPh/CXtOgLxHLkvmzoD6WaHEvDtThfGKrW16MMoVHncr6fwqxFrwFaPzCo2m6o3OD7F0+sbYnpoxyfPeldB8jrp2/puMTxYvw2+YxzZySAvxS4v8TuGlr6z6DJIhg0K/Qqdw6u2pTa9pc4RqVjVeFK15b5abg1x0Mc10fC/VaOnxmdk0+f+Nug6nrMsflY2/CMfw+rcV3iXVp5zJXM4jwzXpUn1TSLn0xDROpd4QvpK26Kq7mPcyyNetuCTEn2o8K6Gr2tdNucTsnXnUHPStA2MzuUuX3HU+r9JGHGMu8vkPSvSuvnZGE4dn5NxhUp9DXo6XNCq5rcXxh5LKbtHQSDGnlK+My1zh2+8dT79V++elti+OXvSC2wxSm23ZZ0Q9lu14IZIIjTmvwnLG5lfO6ayvOZuZfqEYTpwjXPkDOyIUeZCMtQuaSun9Kx5amv+MKWN0yuO2T5pY3XD+3dHhbRKIjSfJC1PokZgCJk6qIqJm1vNRDpx0ZYx6n+sooOfhmYM6xo2K5evQNB5aZBHIr0q9ErgzD8c9Hqlh+L2tO7s74ullRsjwkL8p6W/QOxAXte84Uum1bdxLha1DlLR5E6L5bH4h6PHqs+m25VMS+gn0ffnqjZrx8vicDWD9aJtPO6ARvA13X7KPRM6RvljqJwKpoYD87YP1r9o6J/QJxi8xG0u+KbhlnYNcHPoOIJI9gXfv9Z9P6fHllthx4+mdVnNcHxnVotp6B2Y+SK1rm3qNe3djw4L9/8ATF6O8M6PukO3ssJtm21p1EQwQCfFfP8ATLWVHSJ0XpdPux6rTG/D8ZcO7Vnpy4ZxUvuDgTEfvnwThFwe863YT7SJW7He9y4zoeuDc9H2GN5sptZ8AuxOhCzzmkY+FPiFtOFzmq1h5LUOJW24V/HVvYoxlZ0aiuFR0UgXbpdUwAmEyl1RICBZMqlZEKkFZkJeVaA7oKchA1ROQg6oKPeQOR/OQuagFUSiyoDoSggccwXBY4JxGsfNd5s4FcJjjT98avtWc+RrGdqZ0Uc3KjyRshekAFCYUOio6hWAF0oCESpygCdkKI6hVlUVAAthCW6SmFpKXUOUQq0KmED9EQMqnCVeAEyhe1HkKjmEqQnKpMIiIQxKAHklKc9w5LIy6IDTHNQFATqVcIiwjZVlUVC1ByBAW6nRMVQrFF9WHeSosy7apuVTLKmyiC4g7BLeSsgs1QupSombC8nmqNIHminyRASESX1Q8SqNMDmmO7JVHWEQSRCOnoZUcwlWxvJEvUj7nR/Mdh/6+t9rF9fzC+QfudLSOhDDx/39b7WL69XXj4c0tLxT+SqvsXh/0ktnpA4i/wARq/avcDin8lVV4gdI384XEX+I1ftWWyV8HNsGUe8ogVBz9pUXM2q0BEogZQo2bFERjEKlWoiGyJ4qbsjbqoO6UTNkOMKI0XbcKg/exvtXGHZdtwp+TGq6s9m4Dh4o2iYPJDkKawQ0KOSEI2UG6tRTYh2UbooopsXCJoBHmoNlbd1EyLDYRDdWoo5CKKKSrWCgLiuJGziroXbLi+Ifyo9Usju23C2Ikt+TudPMLpaUwfavzyxuHWtanUaeeq/QLWuLimyo3Yj61MSmT1FStaIENlY3VDZWN1AaqIlSUTd0EGytRRA2mRCNKYmA6IDarQtRICkQo3RCN0aAlcqhsoguSiZMqmohugJG1LlMagawJN3W+T0nvlZAOi5/H7whxpNPtUWrxaWrXNxclzjIJW24Y/G1QP8A5qtS1gzBbnhhuWrVULOladI5okDO8UStiiXzP6Zz5tuH2TIFd3/A5fJp7xnQr6r9Mp8swL9c7/gK+Ujq9dWHlg9EvufNs5nRvidcBvbrvHaEz2l9WtfUpkwSNdANl8v/AHPxv/VDeu8Lmp/xL6hY7NHvX8w/FuzLH1bbUv3D0DHCehxmcfK+uf8AOBd7IH7lCfLKTzGpVqL4bPPPZ+c2+kwxxwntD589NzBqmK9DFerTYXG1rU6mg2b4rzDuWkVnGIkyF7D9N2EMxrop4kt3MD3m0qOynllaSvILFqBt7o03aESPrX9H/A2+NnpsYez8f+J9XHq5y/TXkKIyhcv0l8UpRRRT+knWn41bdai0/Grbrs0+HLt8opzUUW8+GLpui3+cfhweN23/AIgvUbpH7PFFUQZ6qnp/5AvKThvHKvDmP4bidOk2q60eKoaecFfRfEXpx8RcQYnVvKmDUGOczqyA7YNETv5L5D1XotvWZROEPa6HqcdHl9FdItSeBsZnb5O8f+krzaeBLhzzO+0r93xv0tMfxvCLywfhlAMuGFjjm2HxX4MHF5c4gNLiSQDI1K6/Sej2dNhWSnXb8N03isALJtAMlePzW/8AG1Y3NMo1DTzlok6GI3hwP7l72eMzj2eThPHO5er+F69EfAvgbQn6mrV4s0tw67MaBq+TbP02saZwtgeDvwe36nDaRpsf1hBO3KUu59NXFqlN7Rg9F1NwgjN/7r8/2embs+o512fWa+u1Rp433fhPH4njTHT4XE/WubdrC2eP40cdx6+v3tyC5qTlC1i+90YzjrjHJ8ttyjPZOUMq1BdQvQ0TFu8n4FeqPW5ejPgnfS2by/qryoZUcxlVrSB1rerJPgfNfR116a2O1OHcEwo4Tbijh1PqqbxUMuAESRK8b1bpM+pxjHF6XQb8NUzlk+rsXrThdwNvwTgvNzjkhvGuMz9M77V+0P8ATIxurTqUzhFBzS0gyZ/evwPGcTfjmM3mIOpii64eXOazlJXJ6V0WfT5fydfXdTr24fxljBPtDPXj+rKSNEdKsKLnFwzB3Zg7L6mY5YTT57CeOcPUbgZpHo/9HAAkmhT/APxpNxJtnHlkK+RrX0y+IMP4J4f4boYVQZa4S0MbUBgugZfFYr/TG4gcBmwugWNaWkZv/dfC7vSd+e75keH1Orq8Iw4vybpTJPSLjBH0h1/8xX6D6NvTbcdEnG9q+u4PwK7qijiFEns9UTBcPcvyXiXHX8R49dYs5vVPuXZnMa6QFrsoqCpIJ05FfWT0sZ9L8vPy8Ods4bucPVviAW2DWVbHOtZUwKpRNalWY4RtI1XnX01dJ170lcX3NzUq/wCjaDzTt6Tdi3xQVumviy46NG8FXF66phLXh+cuOdrZBifdHvXAVXQRGjeQXndF6bjpynKXX1HXTt1xjDtuid0cccMCSQ3GbTU/rWr1E6T6uXidpn+gavJrhrH6mAY5ht9QaKlW1uqVy1hdAJY8OH2L6J4g9OXiPHMR+V3GC22YM6oQ7XSPNc3qnR7OomOPek+n9Rhqiecv3XpqqE9GWPDXW1evOVzT1dPT5g+xfvHFnpY4zxRgF9hNbCaVJl1SNIvDpLZ96/CGy5rZ0c2GR7F1emdLn0+HHJXrd2O7LlDZcN29999aD8OLxfhw6oM3qPJ0HwlekdG1r8I9F/DmDXtUvxKrQ664B3a5wBgrz56NONm9HvGNljxsmYlUtnHLSqnK0u5H4Sv1rGvTGx3HcXrXtzhNu97j2Wh8ho5AaqnqfS57444wno92OuP5Po35S4VS5pGbYFbvCcauKGXVhdznwXyP/wDzXYq0/kW3J59v/wB0welpi7YjBrcf+f8A918/HpPUxjUdrexl1unOpyiJp90YXj1aoWyWweQO63t/xdXwrCbq5fWzNtWOqANGkN318l8GWnpm49aAFuC28DmXf+6DiP0zeIccwG9ws4Vb0m3LHUjUDtRmHt80w9J6mMo5TcQzz6zTxnhFPx7pC4or8U8Z4ziVau64qVrpxD3OmGA6LmJkkjmVMxyy78ZUMlQbaL73TjEYRjMd4fMbsuWXJFTlaF/dPsWuUVFsYnu1Nc9p3tShum1vxpS27rgntL0I8LWVaUuuqsAMEug+wrFGxW44bom5xS2otbmqVKrAB4iVTOscZmfZtqx5bMYerXo14HUwDoU4atHtg9SXuB31JX6eATr4cpharhCwbhnCuFW7BlDbdvZ8NFt1/InrPU5bev25xNXL989Ow4dNhEx+kLjl8PYAf3Kg0NeHtOU/nRP1K1f9GvHjdsn8spmnfGGEXMQ+Cfuh1g2jxHgt3l7VWnBPivjV57TtdV9sfdFv47w9/YH2FfE9QDN5r+r/AIcyn7Zqj3i34Z63/wD25PrfoFuOu4Ct5PdMfUv0NxC/MvR5k8Bsn6Qr9LduvZ2PIx8BcttwqD11b2LUk6Lc8K9+t7FTGVnRbBC/UInbIZWgBDUMAI3HVLq7BABOiFRRAKA7o0B3QU7ZA3vFG7ZA3vFBPnKnEKz3kDkFyEDhrKtR3dUWA5hcLjeuJVfau6HfC4XGfyjW9qpKGCdkp+uyY49kpcpZ3C7b3IYkInFCDolncGU+CFwTSdEs7pZ3DCpEdkKmzuiCo2dkcoTuqncrLCkQjdugcVNndR03VZ2+KKr3fckpa8Ra3ZTzSzujlAd9ktPFFTlNPBUUtEQo7ISYRpb90tagypKNrOyqDNEsoMqAq3CCqUFBKqUe6mTzSOxRWVSEapTZMAIQMac5kaJp3UG6WgLmw0pdM9tPKjA3Nslpp6h/c6/5krD9fW+1i+uwF8i/c7P5k7D9fW+1i+vBsuzCbhy5NHxT+TKi8ROkj+cDiP8AxGr9q9u+KvybUXiL0jCekHiL/EK32hZbe0L4d3MDn7SrAlE1oI2RtaAdlzQ6CwzVGOwiIhWGgjUJYBWhgqxslgmtlE1sFSnsUbBJ1Uil3HCv5LauKc0AHRdrwr+TG+1WtWYtvafdKijdBooqs7RRRWBJVoSgElXlVxCMaj3KU0W3dGoGgIgBCrJSNRDdDzRgaKCkIkIciNo1CZkHgrWUS7vMXF49+U3rt3AdY32LjMbaDiT5CqYsOnoxp810nC+IBwfbP05j2rnAIYEdpcutbtlQOI11Ux2WmH6G0SSPBElWlUV6LaoM5gnwFe1ZikGyIbIVcqbQMbpg2SWlFmPigYoqGytAY2RNSmklMBhAxW3dC0yiAJ2QEiYgykc1YMICzowZCWBKYBCAmq0CuUBt7wTEtuwKN7gG6ImgV6woUnVju0QuTq1PlFV73czIW24gvcjepB7260ogwOSqUNk6e1bnhz8fUWnLgMseK2/DjprvQp0fzijPdCWD2yinRTE0rM0+Y/TIaWMwJx51n/8AA5fKJHbX1v6Zw/gHDjjua7pPh2HL5MHaqz5rqw8sJ7PRf0Aqk9EN/THeFw//AIyvqUM7Zcd9l8m/c9LjPwDi1GQ7JVcY8NV9ZknMdZkzK/l/4wxnH1XZM/t+4fD8xPQ4x7LUUUXwz6S2DjVm3E8IvbOp+Kq0H5h7ivH/AKU8OZhnGeNWgBaad4/K2OWi9jSwVKjQdnGD5tI2Xlt6YfDlPh3pkxKlTpikx7BcaDQkkj9y/a/9OupvLPVL85+LNP8ADHOH4OQRqeaA7ozqJQHdfuMvzFFFFCgfZ/jgtstVZQK2q2o1EjZdmrtDm2+bRRXBVOBW1xLntFFWqmqi5jwqsqlNVNVblKY7QuFRKklTXwCgj/IgY9qvrXIJPgrzOUXEfpFIpCrVSTCXZMey1SsAlQghTZFK+pRTXwU18FAtVCuR5oZObTZT2jwd1qQrAKvXwTtPkuYDCtWZ10QQUiC5nyKdFW6mvgrAMJJ4SVUooKoghR/2dlK4VCZRR5FE9wwrhVqpqpmbm0xM1SyApAVaqapPeVKlairVTVRcx2haFu2VDZR0wraDAUxUd0zKKiigoXnK0kqM5/jJjFy1Nx+PclN3R3BmoSlhefM29CPAxsV+nej/AIO3Hek3h20cMwN1nIA9i/MdAQvpj0GOGqeOdLDK5YD8jpCoCeRk/wCQXmepbo09JnnP6iXo9BhOfUYf9vSe2pChRZRaZbTY1o+CY5VnDnvdtLjopMr+PN2fzNmWfvMv3/XhwwjFCYRMfoghXQAL2AjQnVZR5jH3aT2iXwj90SrB2L4JRzDM1gP1FfFzjqPElfVn3QPEql10n2tnPYoW4JC+URqSfgv649A1zq9N1Yz7Pwb1fONnWZTD606AKZp8BUZ5vlfotTcLiOhqgbbgOwgQHsa74tC7moBIXp7JeZjBR2W44W79ZaZy3PCerqk81XFM9nSu2SzuilCd1qFv3QOTHCSlHdBSiiFzgEEQHdXmCFx8FMRYjtkA7yN2yAd5TQh2Qo0typYpCd0SpwESoA8wuFxv8pVV3bQCRK4fGmg4lWVZWiY8NW5CmPAgpahcLkI2THAQgQUWyl5YKaheJQAhcxGBBCKoRllVqSifeoiACAmCrIuAv3QObKbAduqc2NlFlwTkhC9OIJCU9qlJeRSITQFWUeCJJc2SqywmuABQviNET2LI0QwjiVCAN0VCooqAMoKdugcJTDBVFvggVlhWiJ5IUEhQtkKidU1o7IREkZEeTQIyBKsalRaCsiJjO0mEQFG6VAlpt6efc7v5lcP/AFlb7WL68GwXyJ9zy06FbCPp6w+ti+u27Lt1+HJM20XFRjC3nxXiN0j9npB4k8r+qfif/Ze3PFf5JevEfpIE9IXEnniFQfWs93s01uda3fy0RNbqhB39qJrtVzR4dKy3RW1uiuJaia0wkoBlQlk7FHCttMzKiALGGYTmsgowyCCFZapsAWyF2nCzYwxvtXHFui7Phdv+jG+1LG5GysCQqVh3JSioSJVgQpspPkrKzC0Y0VNbJVkQlkQigcdlSgGqiU0L5wRjZAO0U1rCQoKUDBRMeXFQsIVMblKFDygvB8lxONmMSeu3b3h7FxONicRqHzhEYxMMFjpaFCNfapTEdlFGp8eSLul4WxEODqDiJGwXSNzcwvz2yqm0uGVAYMy5d7a3Aq0aFTvNcNYUxKmTIyqZVarMrRKqAQrAlRvaVgQVawQKJCN0Si4TSAQooDKvKrIHTdEhM3SmCCmjZQIBB3RN1QZtYRNMFLBAwjDiQlgyjGgSwQMq1TTrCI6JYmYgQqqVGimS8xChMa7rVY9dClTFNru05RcQv5aa8uflFcvOqFh2QZWlpjdC2RCrZTJkEtnxW44b0r1IWjkw0c5W64Xk3FRp3Sx02zyibqh3cT5wibophll3fi3pX4G3E+jw3sAus39ZmjYnsx/6l8SVG9VULRrEHX2L0S6ZMCPEnRnjdnmIc2kXCBvBB/cvO6u11OtUDjJaS0z5aLowlnlHZ9p/c7MdqUOIMZwh5/BVKQeBO86lfdTgQNobJheX3od8Wnh3pmwNr6zaVC9f1Ly50ACI1Xp+XtdlcBALRGuy/Af9QOly1dVjtiPL9a+F90bOn4RPeFqKKpX5R+rfcVKbNAnYAT7F8J/dDOFm0sVwXG20vx7TRdUjct1j6192Tovn303eExxD0M1rprWuqYZUNwPHUAQPgvvPgvq/pvUsccpqMvH+Xzfr/TTu6OZrvDzBJGsCNdks7rIuKHVVQ2QZAM+5IcIK/p5+ISobqEKKEyphAqdQ03SFkC+qNEaLFUV4ymFZiJ8sr5fU8Qob6oeYWKonOUcIZPy1/iFPlr/ELGUTnJwhk/LX+IU+Wv8AELGUTnJwhkm8eeYVfLH+IWOonOThDI+WP8Qr+V1FjKSVHOThDK+W1PJV8uesaSokZycMWW2+f4hQ3zzzCxJUkq3OThiyzevA3CH5e9Y0lRRzk4Y+zJ+W1PzlPlr/ABWMonOThDK+X1B4KffCosVROcnDH2ZX3wqFT5bU8liqSU5ycMWT8rqKxf1AOSxZKic5OEMr74VFDf1D4LFUTnJwx9mUL6oDuFf3wq/nBYiic5OEMn5a/wAQp8tf4hYyic5OEMn5a/xCny1/iFjKJzk4Qyflr/EKfLX+IWMonOThDKN6881BfVBzCxVE5ycIZfy9/iFTr17hGhWKonOThC3OzGVQ3UVgQVnK4miXCeW6+9vuenCrKWFYpjjqZDn1Opa8jYAT+9fB9Joq1A1uhLQPevVv0U+E2cK9DWEDIGvum/KHQIJn/wDRfCfGPWR0vps96nJ9Z8OdP87q/HaH6+GyNdDuY81Q0Rk6Ac41Q5V/Lk5d37THhcw2TyRUIbUEkdkOd8FQcGamPetfxDirMCwDFsTqFoZQoVHTP9UmF6HQa53dThhX7cnU5cNeU/4eZHpe8UUuIOmLFi1+YUAaDj4EFfhVGl11RrGESYAC6jpN4gHEXF2L4gGfxu6dV7W41K03DVo++x2yosZnLqrZA8F/YHR6/k9Lhh7Q/Auqy+Z1GWUe77F6P8PfhnBeEUHxmFBu3sXQkyhtrYUbK2psGQMpNblPLREWkKM4uezPEpy3PCujqvktO5sLccLd+sox7GXd0OZC5xEqxshcNCtbQDrCUBMuRERKD5yWLOqW9vmmIXNlLC8qkaQiLSFSi6FEShLYKNURKjkBQlk80ZEKlFpoPV+aF4gJiF7CQpKKaYIXDYw4nEa3tXdZSCuExhpOIVfaqyRE215kmI0KFzIT4AEkIHOHgoaFAFzVG0wRMpobAVRGiBL2ZdtVQEhOc3MFWTSECnN0KW6nmEJ7mkCUE+SiywCnpugNMSmoTulq0WWQqyphEoSIUFBLYCWWynHZDI8FMLQT1fmp1fmmZVSkIq05I1QGlHNZDolC4AhAptIbkoalMORFsuEFGGHmostjdWrLOynQlv3iFLPuUGwSiARNbG6jjCLx4LNEEzJU6oeJRZlaJINOUxuyOAqyqJJA7dVsjLCVWQqqtLiQVbW/hGqRojY3tA+CD04+55fzK2H6+t9rF9dt2XyJ9zy16FrAf9/W+1i+um6tXfr8ORo+K/yU8c14ldIzR/8AUDiI/wD7jV+1e23FX5NqLxK6Rv5e8Qf4jV+1Y7fLXW5xrR9aIASqbt7yrWLpUSZjkmtQNEkJzWIgAeSYA1Vt1goaf4xyYzuhRIMFWgG6Y3ZVFEaLs+F/yY32rjXd0rsuF/yY32oNuqAM7K0Q2VxY2UUUlAOZwOgRtJO6pG3b3IIqlWra2UFsGqa1wCGMqkoDc4ZTG6XmKuVJQMDgCNeS4rGnA39TXmuvpnM4excdjYjEqiDFp6ukbIwIeZQ0NgjduqyLc0Fp1jzXR8M4h2nWjnT+bK55gBEHZNtrg2l22q3SFMJq3fg/UjABEpNpXbcUKLh88J7dArQicUAhXzVK27qZV40gGqJSVJVRGo0tqYp5KLaE0bIKexRKbsDGvvRwoN0SCgD4JiobK1Ije8CicRvyVNVkgb80RIKtQMpOdOgC5C/quursuBkBb7Hrv5Pb5G7u0XPkiAB3is8l8UaYaQoN0vI5GwREqVzB3m+1bvhf+OVFpB3m+1bvhf8AjdRET4dMOf8AaRSEPj7VFaGUKuaDLmxuaFRstq0HMI8yF5v9I2AP4b42xXD3MLBTrOgHwOv716RUnhj2mcwIXyR6XfBHyPHrTHbdkUrlv4Uj87b9y119ptXJ+BYBitXCsRt7ik8030ntcHtMFsGV6+dEvG1tx/0fYRjFs8OFWi3rBMkOjVeOgaQ7IBJ2kL7T9BTptpYVdO4OxSrkt7g57V7vEaR9a+Q+LvS49Q6KdkR3xfU/D3XfS7+E+JfdLvm+YkKZggcWnL2swBIafJRfy5lhOrPLVk/Y9eXzcOWI1z/SDw9Q4o4IxjDa9IVGV6Lt/If/AKLoBsgeCTlySwtOafA6L0eg6j6XqdeyP9ss+sw+boyxeLvFOFVMIxS7t6lI0qlGq9hadxDjH1LQL9/9L7gh/CHSxircobRug24pgeBA/evwAr+vuj3fUdPht94fz71ev5O/LD2lFFFF2ORFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQQbohqhRNQdf0ccNu4m4xwawbTLxcXdMOA/MzAEr2A4cwtmB4DhuHUmZKdtRDAPYvPX0HOBHcR9JIxLqhVoYeJcDynu/YvR2ZX4V/qH13PPHpcf0/U/hfpfk6/nT+0a4u1OhUJhQQrEOX4rUTWP7foOU1PZA6NRBPmvn300ekIcF9FFxZWtXqb6+IaATuCYP1L95vb2jh9vVuLh+ShSaXPd4ALzF9LPpjPSjxxWp29UuwiwcadGNnEaL9P+CvRp6rrY3Zx/HF8h8Q+ox03Tzrx/KX4PXrOe4ucZLjMr9D6B8BfjPG9GqGzToDM48l+bwS4HxOgX076PHCRwjAK2J12xXutWeQ2/cv6NzqMe3h+O43E1PmX6+9+Z7nDmeSWHdpF4QluMOXDE26Y8Lfqttwvo+stPnlbjhn8ZW9ilDoBsqOysbJbnw4hXUU9LgymZpQuQUpIUOyFBHIJRu29yV85VkFCqdUZOiWD2ioFnZDMI5S3IutRx0UB0Qu2VwJcMw1XCYu4ffGt7V3EnOIErhcZn75VZEaqsrMXdA9oRxLdVQlvdGZUlEhBVHdX2voygc94JGWEghaokDUqs7j8yVRc539GVMplHvBadUpGQ6NGQUGWp4KqqEwh3UeKnghBqAbIss6boXPHiiJcd2EpRzT3IQWXA81ShzEd1Vkf9GUFygLwCdUOQ/mFEGOjuqYAkg7KwJV9ofNVHOdmqZJAQJRSgLXzq0wry/1HKqqpS3HUopz6DRA8ZdFdZbX6GEGWDJUZsVHIIYVKKIIrMZfNUqdsokU128opCGmJlHlCqKkI2EISyRoqp0nZkHp19zwH/UxYfrqx+ti+umd0L5G+54fzNWH6yt9rF9dN7oXfr8OJouLPyY5eJ3SO2ekDiH/ABCr9q9s+LAPva5eKPSGB6/8Rf4jV+1Z7mutzOTRExsFMaBHvKhHguOPDpVCiuCpBUoWBopCsAqwEEaFakQrAkqQLu6V2XC/5Mb7Vx7m9krseF2/6Mb7VYbjKmAQwKmojsgUWyqIhG1WQDugpuyJQBFAQQDRENkKIAkIKduqRZSoGEoKaJcFb2ImsggwmEAoF06ZY4excbjH5Sq/2l2w7w9i4zFwPvhWPPMgxBuVaEzIhGxs7qsg27K1R0CqVA6Phm/BpdS8w4LpG7L8/srg2d0ypuCV3dvVFagyo0yCJUwGO3Ua7IVC06HxQubKsGAyZRQgYCEaCNTWpQ2RtdCKmqKpnZSCivG1omboQDKIAhDiYrDZCXJRteQN0OIgIVOeKYLjsNShNTtALXY1fC3tXMB7T9EONNJf3fyu9fGrBslsSGQ1g8SU1j0WGoBqglG0j3qiw+bVt+Gf41V9n71qWjUT4racNE/LXhWhWXVDSl/5lWf2KuUcpV5B4K8Kytcf0o8FUuO+E7zDagioGGrTdHzoXYKgZdB3GojmFaJpDzHxvDbnBcSuLO5Y5lai8sdmG8FMwDHLrBMUtr21rGhcUHh7Kg3aQvp70muhs4nR9ZcFti6qJNxRaIkePtXym+i6k7bK6duY9q6I4548c/Esomccrh6gejH6SeGdKnD9HCsRrMt+IrVgYW1HAdaORE81++vaabiIiBMO1BXingPEl9w7iFO8sbqra3LCCKtIwQvsnoU9O6paULbC+NKBumNAY2+oHUD+tK/HfiP4MnflPUdH5fo/ovxFGGMad3h9wSo5+QAnWNQFy3CHSlwrxrYi5wnF7e6Dvmh4BHuMLpy11VodT7bY0MiY+K/Heo9M6vpdnKdUv0DHq+n24/xzfIHp/cDDEeHMP4ktqRc63PV1CBsM0z9a+BKjSDG4BXsL0t8Gs476O8awTLmrVqDhSDhrnI0j3ryR4lwa4wLELmzuKfVVaFV1J7eeZpglf0b8F9Xnv9OjVtipxfkXxDoxw6mdmM+WlPNCiJEIV93+nySKKKIIooogiiiiCKKKIIooogiiiiCKKKIIooogiiiiCKKKIIooogiiiiCKKKIIooogiiiiCKKKIIooogiiiiCKKKIIoooBKCJtL8YEoaldNwRwnc8XcQ4dhlqya13WFFpiYnSVXPLhHKV8MOeXF6CegrwUeHujmti1ekadfEIiRrC+nBqAuY4EwKlwrwrhuE0aQYy3os7ukGACt9WvaNrSe6rVZRY35z3hfyt6/l1HqPqGW3DXPd+4+mY6ej6SInJkO3CXWq07ei+tVcKdKmC5z3OADR4r834/9Irgjo9sS6+xRlzd5S9lvbvkuHw8V8TdOfpk8QdIYr2GDF2EYM8luWnpUf5E+ELu9G+EOs9Q2xOzHhEe7n671zR02ExjNy/QfS79KmhiNGtwhwpcF1AS26vge/O7F8TVrh1bdxeS7M4nmUVa5fXc4ucXPJkk6klNwzDLnGL2la21I1q9Y5WtZuv6I6D0/V6bpjTqj/t+RdZ1mfWbeebe9H3CdXi/iSztKdMmiKgNV/INX2VhthSwmxoWtuOxSaGAexcX0T9G1PgnCQ6q1rr+u3tvO9MeC71oh07Lp2Z32YYrJnfdKdumPMlBCxXDC3HDP4yt7FpnGFuOGHTUrKw6EbIHc00AQheBqrjHURlolCRCK8bUoohcSFEpiKRA4aqSiAkLKPK0BA0KAjVNIgIGiXK6QqQo7yVQUFKDmpBVOBGyBLnlphA+hTfq9od7Uwtkqw3VAgWtCdKTJ9ip9tTn8XT+CyYA5JbygR1NP8ymq+TUz/R0/gmZSrBIEIEPtqf0bPglC2pz3GfBZh13QloHJBjG2pxqxhHkEPyah9EPgsqAUDgAgxXW1P6NiptGmAPwdNZLm5hoEotcHEckAihTP9HTS/k1OfxdP4LIGiiDFNvTBH4NnwRdTT+jprIyjwVZR4IMT5NT+jZ8FPk1InVrB7lmZPJLe3fRAg2tEd1jCo22pk602JrW6FWB2tUCzbsGgp049inyan9HT+CyQNFIQfnOJCMRrrEcyRKysWBGJXMLGAdA0lUCsimRNynmFMsIFZEdPsooUiUC37JaYWkqdX5KYC1Y3R9X5KZFYUmNQZSrYHSg9OPue38zWH/r632sX1w3ZfI/3Pb+ZrD/ANfW+1i+uG7Ls1+HJl5aXivXCqh5grxQ6Q/5fcRf4hV+1e1/Ff5KqDxK8UOkP+X3EX+IVftWe1fW58E/WVMxHJEwSPeVHNnZcjpQGeSv3KNEItPBEIHKlFEFgSrAhRqtBF2fC+uGN9q4w6LsuFzGGt05qbG6DYUMlTMjbqEtWyiC0qCSU7q83goKRB5KyxUEIwJRmkSOSgpEcwgHKmMb2QqyHyRtECEFZVYEKwJUyoJKpWRAlBn8igId4excZi/8fre2V2Y7w9i4zGDGIVR4qtjFZq0FMagp6MARAwoBHVVlUzK0BB8CIB9q6Lhm+lrqDjJ5ArmwZTrO4NrdNqgxlOqmB+gMJiDuNEREpVpWbc0WVG/OElOOhhWE5KlFEEVhvOVA2UYaQgKnsUYEoGCJRZsqAsqtUHSrQRWBKpWXZWzEoBeQwSdhrK5TEr35XeOc3VgELd43f/JreBu4bLmAY08dVAsOifNG1LAkpoEKLKEDKNrYKFjSdUY3Uhs7eS2XDvZvj5iVrJ2WywLS9nyUjqQftR6pAdB/8yaHzyQoUhUWyZBh3ihg+KJmwCKTHsF9uyuxzajBWYBJY7Yr5l6cvRrfcVamN8L0sxdL61q0e+Qvp4EAwdB4jdNa9xbGbTzG4VoymGc4/t5eYhYVsMvH291SdRrM0fTcIISbes6g6Qcsaiea9BOkfoJ4b6RaJfVoMsr7UivSaBPtXzLxv6LvEvDRqvw9gxWhPYFGc0e9dUbIyipZVL8nsOKMRwyqypa3da2e0yDTquA+Ewu9wj0lukDBOrFvj9YsaIAc1p+0LgMR4bxDCq9SjeWla2rM3Y+mT9Y0WtqU3U4DmlvtVNnTaN39mMT/APTqw6ndq/DKYfQFt6bfSNbgA4lTcQNzRb/kvxri/jG84zx27xS8DOvuHFz8jQASdytHknePioGHy+IWejo9HTX8nGItXdv276+blYdgUIEphpkMzHQbSggrs/w50IHioAIRtpSJnmq6vSTLRyJBSv8AJUx3AVETmFonT4yhhQhFFFeVBSivKqQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFFEEUUUQRRRRBFFZaQplQUrAEK+rJRvoOpgZhqnlPgoqAwiyAnRwQxCIW0wRrC6bgPjy+6PsfoYvhpa28omWOcMwB8YK5osIOqvWNBBTKMcoqVscpxm4fvWLemf0j4tTLPvuKALQ2WUmjb3LiMc6eONMeZUZeY/dPa/vBry0H4L8+LHDcJtG0dcHstJB/NaTHwC4MfT+lwm8cI/8Ax2T1m+ceM5zTIusZr3RL6lZ9V3PO9zifiViS+sC6JjWQNl0nD3R3xBxDVjD8LuK7ScoeGQPrhft3AHoh3l86nccQ3Tbal3jQE5j5LtnKMYpy5Tln+T8K4R4KxXjO/ZaYVaVLp7nAFzRoCvqPgPoOtejS3oXF1FfFKoBLzB6or9j4S4FwjgTDm2uE21O3I3qhozFYfFtTrrumQ0NjfzXNlsmVsY7d2gzOc5xOhO58VbnaIy3wQOaQFhLWILBlWoGxKh7KLUTU10W54VZlNQ+K0zzJlbrhZ2tQeCsU3/WnwCovJ8FMhUyHySyka3NKqo3KAjaIQVjDR7UsLVPaoHaq3aoFQUQ2RwFWVRQE7JebK5McICWRLlIqdZV5lMqmVFbTMhLpVqiEWDChCLKqIQKJQlsoywiSgJhBMqB2hKYhLCSgBURKIiFSBZMIamglERJCt9MuCAWFR4zEq20yOYULdUCXNgqk7JKp1OdkClEZpEeCrIfJBbXEoX6kogwtVESUARAQEkHZOA0QlmqAQ7RXmVGmZmQryorb88xRwdiVx5rHGoGqysSDfvjWMLHDdNNlRYJ081R1RObqoBqgDKplRkjZCgkKQrhUpEhSFFN0sVCumwZlZEKNOV4Sx6Zfc+BHQ3h/62ufrYvrduwXyT9z5/mcw/8AWV/tYvrYbBduvw5MvLScWfk168UukMf9P+Iv8Qqn617W8V/kx68VOkP+XvEn9+qfasts0vrc+wQCD4q1PnFRcsS6UUUUUoXCpEDoryzzUgQQFchQs1CLJoFE+BQIJhdtwu3/AEY32rigyCu24X/JY9qR3G4gK1EbWSEVRhiUSEiHIhsptNoooollopIURBshLLU0yiVAQrSy0Vz5BUBJRZEstAztD2LiMa1xKpHiu5He9y4bFfyhU/tKEsZgIGyuEQ3KiAUW6onRE1BTQQmZMzVSJhnRSOg4XvyHOt3HSZC6JpkH2rgrau6zuGVG+Oq7m3ri5psqN7pCmw1TdTdMYxSI4ZAhDiU1zcyoU4CCUySDKtwmFAMquVFi2AooUYjQBCj3BjZO0aopWtxy7bbW+SYc/ZBoMVujeXjjPZZoFjBs680LW5SZMnmmM3UWI1pBGiNRRQG0z2SiA1QM2TFNi+YWzwP+OD2LWDdbPA/44PYljpNx70xpgIG933olMAw4QhzaqlFIYHjmUYeORSFbNHFRKJ8Hl0iN0stJpkTHkFcqSpjsyay74WwvEmFtxYWz847ZcwEn3rjb70f+BsUrGrcYFTzTycRP1r9HBVypufdXi/Kx6MnADnk/ekNB5Zj/AJrKt/Rl6PaLw92E5gOTXkL9JzQUxrtRG/IeKnlKKfBXpB9Fo6NOK307Si5mGXIz0gTIavyciF6C9PnR4zpC4GuadKkH39ow1aThuT4L4DvLOpYXD6FZhZVpPLHA+IK6dc3CtTb9F6D+ian0u8RV8EGItsLvqS6hn2qPkdn4E/BdxxV6GXH3DpuKlK0oX1vSMB1N5JPuhfj3AnEt1wbxXhuL2rzTq2lQVMzTGYTqvWbo14+tOkLg+wxe1rMeKtIdYwH52x0XyPxF6pv9Grbhjyxl9P6T0Wrr7xympeUOMdHOO4IKhvcIu7cMMOcafZXNVbF7BqABMRrK9ocU4fwvF6Yo3uG29wIhwqMBlcPxF6OPR/xJRdSr4BbWxdrno0cjp9q+b6P4/wCjzxj52ExL1eo+Ft2M8sJ7PI91u5vJUGk7BejnE3oCcF34LsMv7uzceVar1gC/LuJPueGM0nF2D4zSuafJrmGV9V03xT6Z1P451/28Pd6H1evxi+NCIQwTyX0NxN6F3SHgB7GHfLmD6ILgOIOg/i/h22dUvcBubdjNyZ+xe/r6/pNv4bI//Xl59F1Gv8sX5vBUW6q8PVqNPM9lVjhu11MhYf3vrmcrSY8WwuuM8cvxm3NOrOPMMGFE6pRdTMOEFLyq89vLOpCplJ5IsiJoAGqmItBcFSCmwDyKosA5JUe5/wDZakI8vkpl/qp29wEFSCjyqZUqPdAIKiZkJUyRuEqPcuC1E2PJDl8k7e63YEFSEzKVWUpV+FbAoiLPNQMjdKosKkFGW+CbRtalbYKP+1oiZIylQtI5LYU8Oqvfkc14PkxbTD+CcTxW5p0bOzr3TzybTIn3queeGHfLKGuOrPP8cZc3kd4FQsI5L9lwv0YeP8aqUmW/DtxSD/nOcYX6hgf3P3jG96p19dUbJp1eHM1AXmb/AFXoeni89sf/AK7tXpnVbe8Yvk3KTEAlPt7R1bYhvtC+/OHPufHD9q6m7GMXq1hpLaLi0u8pX6twl6JPR1wnDqeE/LH/AJ14/rF851Hxh6Zqj+Ody9fT8P8AV7P08y8E4GxTH2/wLDru5dMZqNOWr9X4Q9DrpB4u+TuGHU7ShUeGl9dxBYD5QvSnCOEsE4doOp4dhVnZ03bClRa0/YuY6ZOk236L+A8QxSrWc27NN1K3pZokkaH7V4Gv4yy67qMdHSYRMTL1svh7HpdU7N8vMjpq6K2dE/En3jdfsvbmkAahYNGnwX5y5oBfGo5Ld8X8R3fFOPXuJ3lR9Wtc1HVCXuLjBOgWsw3Dq2LX1vaW7S+tWeGMA8Sv1PXyxwjn5fB7anOeHh+r+j50SU+kfHqlXEKTnYZQaC8xo7yX0RV9GPgVv+r/AKz/AJrp+h/gVnR5wPZWOXLdVW9bVcRrJ5LsXdtZznRjhb8ro+jdwJSOuDtf7arl0WCdE3CfDoIscIpUjzntz8V2Ciy5S04QxrfD7WzYBb2tKgB9G2CsnV2pcZ81FJWczMp4wLrARqVy3Ew/hTfILpDuFzvEv8b9yrHZNU06B5GqIbJb9ypTBbna6KiSVSihJblueFu/WWmctzwt36ymx0Y2UUGyisIheJCJQ7IEkDkqhWNyrQAodFFHd0IBelfOTyJCUWwUElQaqjsrYiKASAoNVHsRMENAVbLUqkTqidslndLLE4NhJe0RKYBKBxzHKlpgEhTdFkKuISwEeKmUK3bqktFllkclSY7ulLSy0QkaolEssCit26jRJSy1ZhO6uWoXNhUllo7VDlPgiRDZTEkSURCo7hG/dCpSo7KoRKIin51ibSL6tI5pI2CycW/j1b2rGGwVEqO6rZEqcpAEaqZT4IhuiQCAUJaZ2TFFAXlPgoGmdkxRABBhQAl4hGdlKfeCD0u+586dDlh5VK32sX1uNgvkj7n3/M3Z/rK32sX1u3uj2Lv1/i5JaXin8mPXip0ify+4k/v1T7V7VcU/kqqfArxW6RW/9PeISOeIVR9aw3L63PfOKYGyAgaCfimsELgdISzRDkTlICvjNIJyIgzRMgKKZyAtEIoVgSrgKlgYXbcL/kxvtXFkBdpwv+TG+1a4yN1CigUUopFFFYElClKIoCkBCkA0VO3RKASUKW3ZXCuIhQCUKQDVEqbGqtCgDvn2LiMU/jtX+0u3HfPsXFYiAb2tP5yJY42UiVIJ2VtBB1QQMgolFEERNUaAVZAGyCniSuk4ZxAPabd5iBIXPtAOvNNtq3ySuyo3SDqpHeBskg8tU1m6xrasK1BlUGc4hZLN1Ni1MsqQjbspRYcimRFJVyVWSwNbBCahkqpSJSLshjiT3RK4/GLkX1+deyzZb/Gb4Wlk/Xtv0C5AE5iZ1Sw0bI2boG7QiBgqA0booQN5I0FtTEAIUD9UBrZYD/HvctYXBZ+APm8CDqjsfaraq5e9EICmJFqK9FSmxFR3CtQROqkNGyiEO1hEgIbK0MqSgIbo+SVKsE+KK0M7HQGeS+MPSj6L6fCuPffjD6LvkF6cz8o0Y46mffK+zd9JhcZ0qcLW/FXClzh1yA5tQENMbLTDKMfLOYmJeddM5V9R+ht09DgbiIcPYvWd96L1wDJPZY//AOFfOnFXDVxwrjFzh923LVpO7GmjgsCzun2tam6m6KjHZ2umIKjrel19f02erZ+47Nek6nLpdkZYva63h1FjgQ9paC14Mhw5FMK+avRF9IK249wSjw1ilctxm1YBTc5341oH2yvpbUABwhx1jw9q/lL1r0zb6X1E47Pf/wCn7r6b1uPVaYyxlUK1AiI8l4EZZZeJp6vbPzAWNa3uiPase5s6N0T19GnVB5ELKgFSAurX1e/V+OcuTPRr2fljDnsR4D4dxemad1hNrUaRBDqQP7lw2J+iz0a4k99Srw1bNqO+e2kP8l+s93ZUe0IOy9XV676jq/HdMOPL0rpc5ucXzhj/AKC/AOJNc62NWxJ2FGnELisT+52YMe3aY/XYDyqNE/avsTw12UAAMwvZ0fGHqeiK53/24tnoHRZ/7XwriP3OvEACbPHKLz/3mi5HF/QA41si75Lc2tzG2UnX6l6LloO6sDLtI969bT8eeoYz/KIlwZ/DHSZPMev6EvSNbf8A2VJ/m0u/yWtvPQ/6RLds/ek1NdqYJK9Sw4jYlU57htr7V6WP+oG//drhxZ/CnT+cZeTF36M/SFZB08O3T4/NprT1Og3ji3eQ/hjEQ7yoFevcBx7VNh9qvq6Z3pUT/wCVdmH+oeUedTn/APS2Hu8fR0NcXDfhvFf/AOHKn/0e4qn+TmLf/wAOV6+OpUXb21A/7L/3UFrb7/JqH+4tf/cP/wCJn/6U/wD9PIYdDfFh7vDeLR/dyp/9GeLztw1ihP8AWoFevQtqAMdRQH+zlM+TUAPxFD9nCj/3D/8AiR/6Vi/LyEZ0H8cVCAzhnEtf+5K3OHejP0gXzZbw9cMPhUpr1j6umB2aVEf+VUGZTIbTHsCzy/1Cynxqax8LYT+3l3beh90iXW2DFn9qm7/JbG39CHpEuXNz2lOjO+fMB9i9OC5x+cVMzubifeuTP/UHqI/DCm+Pwtp/3S88cF+588YXhBub+yoe0mfrC67Dvudddrmi9x9gP/d6/avuAEtmCqygcl5Wz499Rym8Xbh8NdLi+SsN+548OUXB17jtzWcPmMaCD9a7rA/Qt6OMLphlexbePHzrikv3sCDpooRO+q8bqPjH1TdPfOv+noa/Q+kx84vznAfR96P+GagqWHDtpReOfVD/ACXaWnD+FWQaLfDqFPLsWsAWxDANkYAXibvXOu3flsl36/T+m1fjium0tpkANaPBoUaBvrKhMqAxovMz6jPZ3zm5dWOvXjPaFnUIVZjmSB4hCQTTJ1l2gDd1lrx+ZnVef03ieE8p8Me5uqNhb1Liu9tO2aDUNV5jLAXmj6WfTq7pK40rWFhXc7CLAmk2Do4zqV9Cemb6Q1PhrC38JYPXJxC6H8Iewj8GPBee1zUdWruqE5nuJJPiZX9B/Bfw/HSafqt0d58Pyr4g9Uy2bJ0657Iars4LnHNzJX0T6LXRWzHb8cR39Fwt7Z/4FrhvU5OHun4r8Y6PuELnjjiWzwy3Y5wquAqujRrZ3XoHwnw7a8IYFbYTaAGnQaBnA3K/Utmd+Xw+ONTcNzUeSSZLXExHkq2RZgW68koknZcU3LojstwyqgZEqusz7hQaGFILkUDhJRnRVGqigLW9oLmuJ/40xdQN1ynFLiLpihEw1buSW/mqqVDO6omVBEFqHZGAFVSANESSN1ueFvx1ZaciAtxwt+MrFB0aimU+aFxICtYJDU2CX1jlMxdoli1FWUq4SywuVDZFAKGEtFohfsEUKEApZZQ3RIiweCBwISy1oTurgqlVCnbIPnJkSqyjdAMKQqJ1VSUTaITuiVQiJChcmFvglxrqgpSERGiFBIUhRRAD2yUOWE1C8SNECDuFcKEQfYpn8kKSFTtlakSphMQBvdKFw13hNgBVlE7KbSVA/OKtNIkIer8ksfn+Is/0jWWLkWbiX5Qre1YpOqy5wALYBSzujfMoQNVXkKhREQqgqYyFKK3NICoAwrRlYiiuCpBVhR2Up94K8qKmztbIPSv7n3/M3Z/rK32sX1u3uj2L5L+5+NH/ANG7PT+mrD62L60Gy79f4uSWk4p/JVX2rxa6RP5d4/8A4hV+1e0vFP5Kq+1eLfSGJ47x/wDxCr9q59y+uHPNIHxRBwOioM8fNWGgLgdK1FFFaEIrAlSFY2USlAIRAFx0Ua0uRBpadCoAlhA1XZ8Lt/0Y32rjnZoMnRdnwv8AkxvtWmMxCG3UUVgLQWWqAQrKiCKKHRQGUEVjdTKoBBQHEwrGirMoDKCZVaiiAQ3tn2LicSMX1b+0u4+cT5LhsROa+rf2kugsCFFYEqEQouAGYyESHKZCYGEpcAmiFZEqKJcCwYVEyIVhpKIUyZ2S4G/4XvS4OovIyjurpQQ0SSFwVnUdaVWvBAAMldE3im3hmZhMbwlwN57wrmOYWi9a7f8AMPwVjim3PzD8Fa4Vpuy4+IVtcSdSFpW8U2/5h+Cs8U2w+YfghTd+whR4ySSRAC0o4ptxqGH4JN1xMytRqNaIc7YlQtDXYze/LL0CewzYBYI3KKAdT3vFUG6oGAwpmUyqwwkqLgMa46I8yFrSIRZUuASHmiQ81IPLPNbDh8RfgeS1xmfctngIzXrT4boOrDcwM8ip1fminMJGmqiCsvmrGiLIUJBBUwWioiVCYVt7RhWLRre0E1CGEFEostFFeUqlJawJKsCHFUDBVzLiha9OYkLUcRaWIAG2q2zpIK1ePNmwnxUIq34F049FzOL8Hq4jZ0oxO3GaW/ObzXyXcW76FQte0tc0kEHcL0NFOSQdQRBHIhfNHpH9GdvgVwzGrFgp0bjV7PNb6s+9Swyxl+VcDcXX3BWP2mK4bXNK7oVA5pBPJepPQB03YX0ycJ061KqxmL0Gj5TSnVxGhdBXkoHhsAaEDddz0VdK+K9F/E1li2G13030XQ+mD2ajJ1BXz3xB6Hq9Y0ZRX8q7Pc9J9Sz6HZEX2ewkAAFpzBx0PlzRL8+6IOmTB+l3hujfWFdny0Adfag9pmmphfoGYdmDM6BfzH6j0OzoN86MsaiH7L0nVY9TqjLGVqKSqleZ/l2qduqRbqiIUxMUt4UooooktFFFFCJRQiSoolzKEgKKKKKWtUeZ+KkMPMylXF1StLd9xWqNpUGd6pUMAfFcYOmvgc4j8i9YbEXBMAdc3Uru6f03qeqxnPThMxDi2dXq1Zcc5qXcZI5n4wr/APmpSqNzTuaVOrRc2rRe0ObUY4OaR7kwEkT5wuTLVlhPHLy6MdkZxyxWQqy+f1K1FSv0vH8u6KKKKapMxSKKKIhFFFeVZ5RMikQ2VQVY0UV3pSey9OaokcjrylVqTyGm6FrgA4ugFvIq3CsojL9pq4uBF2kZmgjdfjvpF9P2H9DfDr6bHNdj94MtC3mSzwLvJb3po6aMH6IOGKt/dvZVxCox3ye1BGZ7uW68tekrpGxLpG4mvcXxSu+tcVqh3dOVvID3L9h+Evhid+X1XUY1ET2/y+G9c9ZjThOjXPeWs4t4pveKsYusRv6zri6rulz3GTutVaWlS9qsp0aZfUqODGNbvKxh2nL6P9FvojbjF2eJ8QyOtqBy0abtcx8V+91hpxjDDxD8rnLLOeWU936x0BdFVPgTh+he3NIDE7hgc8uA7II2X6tliANAjp0C1u0DwRGmRGq48srltiDlCjeyj6onwU6o+IVLXtWnkEMQVCCFQMpZayUOczCJwhpQBpJlLLXmIXK8VH+Fs9i6rKSuV4qH8LZ7FEjSPElU1xROEoQwhVuBbt1REq3bqkuADluOFu/WWoLStxws3t1lMTY6UHTYKHXkFBsohM0EgBVCIiVREIiw5VXV+aJRESURCBNc1LyoIBKvKoBCtBWVC9Ghc2UFDZLd3imIHCSUVuAqRKsiFTT2kSAt1QkQjO6EiUSEaglQahXlytKoaBClgwqIlWqJQoslUiLVWVClKKyIVHRCgucQVQeVZGY6KgwoUstkEoITI0hDkPki0AyqiITMh8kLmmECwZVqAQogivMqUQcBiX5Qre1YpErJxMxiFZY2aVziiIQuREyVAJKJCBqiVgTKmVCgnVQaKsyuZU+ClqKlY1U3JSDdFT7yqFdPvpcj0q+5/adDtmP+9rH62L6zb3Qvkz7n/wDzP2f6yt9rF9Zt7o9i9TX+Ljy7S0nFP5Kq+1eLnSEI47x//EKv2r2j4n/Jdb2rxg6Q2Tx1j5//AHCr9q5tzbV5c5/7/apMKER9f2qwJXE2nyqQoiDNUWVEKGygaY2UTGnshEwpum6KUJ73uRtEomQkyF2XC4jDG+1cgWQF2HDP5Mb7VKrbwrGysbKLcRRW1RyCjqFGAgqDdGgiqQrVZZQWNVY3UaIVoIoopKCePsK4a/0vax/rLufH2Lh8R/jdX+0qZBbCAVbjmOiEbKTCpAuCmNBCW18uCce6FIFWQQo3dG/ZBVPYowYKCnsUaCyZCHKfAKxuiQSPP6lYiN/qVKILPkfqVEE8/qUVt3TkLb5/YjDAfBCjaU5SJCtu6uVQ3KXYYjYCChbumDZBY3VyEKiA0MaolFqJ/ktnw/pdgc1rButpgP8AH2IOrYNCOcosp8FTO+famoiUGyW7vFMS3d4qYQjWyja2Cqp7FEpkRRRRVBSFR3VKK4itu6pW3dAR2Wsx7TD2k+K2cStXj5zWDW+arKYcyCS6V+Q+k68epdEOJk1IC/YKa/FvSiqRwvZM8ahV8PyMvD5WqQHwNQI1V03BoJ8kLxFQjzVA6L0O99nJHZ+gdFvS1jXRfxFb4lg1y+kQ4dZSJ7Lx4Fem3Ql06YL0xcP0ruzqtoX9JgbdWriM7XRqQvIxj8p2mF1fA/SHjPAmOUcTwm6dbXDHiWh0MPtC+T9f+Hul9Z1eKzfRel+r7OizrOf4vZWRMc1NDsvnD0fvS2wLpItaeGY/VpYdjmga52jHnyX0cx+dgdOYESD4r+bPVPRer9K2cc47P1vouu6frsbwlYUcpzVOIXhz/l6kRXZSikqKEoopKiCKKKIIooopQ+WvTs6QcW4Y4YwvC8NrGhSvagFSoNJ7LpHxheflK9rOuy41HNfnEvzEuB1mF6n+kd0H0+mvhMUKBNHFrU9bRe/Zx8F8NUvQ96Q/v4bU4Vpm/jD3Q1uu6/pD4V9S9P8Atka+cRlHl+V+tdJ1mfUxxl9T+g/x3iXE/BFxYYhWdcMs6j2sqP3awExK+lmggQeW6/JvR16GD0N8Fsw+4q9diNyS+u4GQCdYC/WQcwc7lIC/HPijdo6j1DPLpfF/p956Tr2a+ljHb5Qq1PeovlLh7lxMRSKKKKJVlFFFJVULG6uQh3URC5CmYAxzQgIieroOqEhjG9558FfTqy35fKx8o5Y4Y8sgvqNaPEL8v6a+nvAuh/B6rrmtTr4o5p6m3a6XExzC/POnz0vMH6Pxc4Tw/W+XY0AWl41bSPiV588b8aYpxrjlfEsSun3N1UJzOLpHuHJfsHwz8GZZ5Y7+s8PgPWfXuMTq0T3huulbpbxbpPx+4xHE676mZx6qiT2aY5BcAXgzpMqiS6ZQr9016dejGNeqKiH5lt257suWc9xM7y+2/RJeK/R7VaBJp1Yhx0XxIzvL7J9DS8NbhHF6XKncAfUq7PCmPl+/iZdIymdkLtYhMfvPiljvLiny6Y8CGyiiiBDhKECCmITugjjLShGytRBY3XKcUibpi6pcrxP/ABpiSmGlynwVQmygdzWMeUlkyVSiiSIdluOFu/WWn3W84WZ+ErK+A38EBTZE7ZC7uq6uSpComVSiIjwiiiiJU5LTHJaCSoq+cER2CClUhQ7IUEkISojDgGhEcSzqEA7LpKYSDshcJRPgB1KhEIg2DuqfuiYC7ZDCJREhjRCWnwTFDsgUooogp2qE7I0J3QC0bq1FEEJhVnHirInRV1aC0DuaNA7mgVMKSrAlWGaoBUkIywQhyjyQcDicHEK2qxQAAsjE/wAoVvasaVzpXpKvRBIVyETCm81akhSQiQw1SFUhEDogqFYGquQogiumDmUG6Kl3kHpP9z//AJn7P9ZW+1i+s290exfJn3P/APmfs/1lb7WL6zb3R7F62v8AFxbPLR8Ufkyr7V4x9IH8u8f/AMQrfaF7OcUfkyr7V4y8fgevfEH+IVftWO5rr8udG3w+xE0aKABE0Lz3TKoUhERooR2QiAwqDZKICSjAgoiQ5NUYbARgbKboqA7LsOGvya32rkS2RA3XXcOHJhrZ11QbgDRSFBshD4eZ2QGGyryKw6dtFcq0AckK4VyqVomhWVWBCuVStE2IooqJhWFkSqyKZkZf2dkAjn/ZXD3/APHK39pdwDmnl2Vw19/H6w/rLDIKCmigGpRMAJVY8LcVNiQmqsoCtSmqEBorQyip6nVEStqJVEKwJKKiGyih0CGUBKKDZEMsa7oKaiUloUkclaBRMBW3tqnCQVdPRRIYxiOFARConVIDWbFEktcc0TomA9pWBjdFCBXKAkQGiEbK27qgvLJWywRsX1Na1roWxwR037At8fA68b+9Gl7fFTMfFSiTFIS8x8VMx8UQI973IhshbruiQRRRRBFFFFcRWEBPaRt2VZF9bGi1nEAy4c13mtkWDeFq+JHH5Cxs6Tsn6TDnGd4L8S9Kl8cP2A/rlftbCvxH0pWl3D9iTqM5TX+Sufh8uuMuVHZQ973qO2XpuVQMFFnQqKBn2WI17OvSq0qjqdSmZa+mYIK+rugj00MS4Qp2uFcTCpimHNdlFeZfTHmvkWdZRiqQAA4hcHWen9P1+qde6Ho9J1+zo8+eD2V4I6S+HOkPDaV3gmI0bkv/AKIPAcD4ELpMxdyDYPd5rxp4M6Qcd4GxCleYNiVezrUzI6t2h8oOi+xeiT072xb2HGNmXPOhuqJEk+Ll+N+sfAuzDlt6Wbj9Q/ROg+KMdsxjtipfaZ3Ctcnwd0n8M8cWoqYRi9C5eTORzgHDyhdWNNe+RrGw+K/KOo9P6vpJmNuuez7XX1WnZjeOaaqwqJbzMHwVrzqz85N45T3vsiiiiLIooogMbIXVHRlzQApKpaRlMeJVnCJ8qA8TmVqKKF4ioRRRREooopIVcqq5hEzSbqN3QPcS6AQBzRNOYGABG5L/AP2VtWvPd+GNqTswjvM0M7FAuX4z6VeFeArV9XGMVo0nMaXdWHAOPkF8ndLHp6uqira8FWpoicvyy6gx5gL6/wBN+FfUPUZuYrF4PXetdJ0sebyfWXHHSRw/0eYXWvccxKja5BLaTKgL3eUL4c6fPTPxPjVlXC+GC/C8NktNcGH1R4hfOXGXSFjfHGIuu8XxKvfVnHV1R2nwGi5upUOvaJX7d6J8JdF6XWeyOWfu/OPUPX93Vfwx8HXuIXFzcVKtWtUq1HmXPqGXE+axC4kySreZIQr7uuPZ8rlNzaKKKIqtuxX156GP8nse/vDf+EL5CBX156F4LuHuIPKu0/8ApCy2eGmHl9Hu7iBiY8RA8kkmDouGfLcxRLzHxUzHxRZSE7qmklWd0VUoqLsvJVnB5Qi0COy5bif+Pj2LqC4Ll+Ju1dtI3jdJGmO6F3eKZCBw3WMeQs7qlY1V6N3EpIobrdcK/jq3sWkNQToFuuFnDrKyviOkQv2V09WmVCJV1SlEZaAUJEIKJgFLzpjtikOIB2RMDzqplVI8FaJRRUd1UoCQPUJMISZQRRRRBFFFECjuqVndUgpqI7qohRBFDsoqcgA7qkRCqCgpSEUITusgJ3QunkmRKjQJQJ7QUzuWQRohhVkAEtzJcSmKQpiaAMbBUfujhQtBVpyColTIjLQBKAkqnIfn+IM/hlZYwp6LOxJsX1VIDRA0UOgnq1MicW6qsvtQKyKdWmFsKe5APVoTT1TcxUidUTBXVqNppuX2q2N1RnJfVqU2dpZGUKBkHQIq9IPQB/mftP19b7WL6wGy+T/QCGXogs5+lrH62L6wGwXra/xcW3y0fFOmGVfZK8ZuPh/06x/zxCqvZnir8mVv7K8auPQBxzjv9/rfuWO5rp7y5wNn7VC0tTWt0HsChZK8921BeUkKFpIhNAEKZURUBFIDmVWWDumKiEKhQnxRAeaGIKOYG0ojjCR5rc4ZjdOxtxSewkDmtNOngrDj7UV4ul9a6P5h+CIcVUCPxZXNAGEQ2RFOj9a6Q2YVBxZS5sK50aqHRSinRniulGjDKH1qZ+YVzoKKT5KF4iJdJ60UvzHK/Wmj+YVzcqASpiaJiHRO4qoj5hVHiuj9GVzrhqqAU8pUp0Y4rokj8GUw8V0SI6tc02AQjkeCcpKdC/iZnzafKFz9w/rbh9QfOM6qxB2V5VBRQmUxrSNVYaAjbHgoax4Dqqg+KZA8FIHgiaLg+KJji0o8oQ9WZ8kUyj2GrBhUAVZBCKVK5lTKhEyj1QqUGyig2nwUGqFIrbuqVgwpKWRKsdlUDJRZVBQ8qsbKsysbKUStvelNbvPklDdNaloEpI8VDqEOV3iEsHmRNcAgU1UBgE81k4fcizuBVIzRyWG1+XcfBG18nwVrkdKOJqZbqyCq9Z6X5hXOGDzVZUuR0nrPS/MKnrPS+jK5vKmNMNCXJTom8U0h/RlEOKaR+YVzh15KoCXKKdJ60UvzFPWil+Yua0VSEuUU6X1qo/RlT1qpfRlc5CkLXkvxdGOKKLjOQpg4nogdwrm6UapukQqTkim+dxTSg9grExPGGX9u1oaRHgtZtsqIcdzp5KvKUxCAw2V+Mek+01OFLKpG1QjRfsx7q/I/SXYHcC255tqT8Vtp75K5R27vkw94+1UTIRPGV5HgYQnYL1JcaKKKKBYdChdPJUopsWHQNtfFE2odpIHgCgUUJtt8J4kxLBLllawvri0qNMg0ajm6+4r6L6NfTY4z4XrUaOIPZjdi1ob1LyM3xK+XmE5gmxl1+0Li39D0/Vxx24RLr09Vv0zeE9npTwN6dXBmPUKdPGKRwm6eYhwJA96/a+HelDhXixoOFY3bXJInIKgkLxwbcv2zHLyA2WZh/EF9hVUPtryrbn/u3lsL4TrvgXoOomctU8ZfU9P8T7tcccntTRe24P4Nwc3xBlFAmMwJ8AvJHAvSM484eLBacT4gKbf6PrjlPt1X6vgPp4cc4ZaNbXfa3kc673En6l8Z1P8Ap71MTfT5W+i0fFOqYrZi9GC0tGu/LVCDOmx8yviTAfuhdWpTH31wJ9Rw3db5Y+uF0tL7oTw4af4Th6/LvENZ/mvB2fBHq2H+2HqYfEHSZ/t9b6DchUT5hfLVp6f/AAbWIFTDryn/AGmN/wA1nf8A8+PBJBItq/va3/NcU/CXqkdpwd0eudH/AMn0vnaNz9aIxGh+tfK1190C4QouinhF5XP9Vrf81hP+6E8OFrsnDt/mjSWs/wA1vr+DfVM+84OfP17pMZ/J9aCXGGxI31V7nTteQXxDj33Q24yFuF4EKTvG4AA+qV+f8TenTxvi1q5lA2ljOxoE5vsXqafgTrtk/wDk7Q4tnxN02MfxejVS5pMBJq02tG5NQLluIOk/hjhgF2JYtQoAbw6V5cY/6QnHvE5cL7ifEKzD8w1nR9q4W/x28xCs6pc3FSu/xe4lfW9J/p9ox77tjwdvxXPeMIeivHPpzcHcOCrSwlr8UuWnTdo+Oy+c+kj02ONeKTWpWTqeF2j2kBlNjc3+8F81m7c8QQI5jLoUqo6RMR7NF9v0fwz6f0UROOETMPmup9a6rqLrKobHGuJMSx+u6viF7XvKjjM16rnx7JK1zq7naHbkOQQF0tA8FS+mxiMI44xUPAyyyynlM915/IK3VJGwCFRWiaVWTKpRRQIooogLLqF9a+iHetwfhnF3vaSK9YHX2L5LAkTtHivrj0erPqeAaVQHvvk/ErDbNQ11+X7t600qjcxYQdkp3E1KJyFaBzhkAKXEhcE5d3Q6H1npfmFT1npfmFc4WRzVZVPKB0frNQb8xyA8U0p7hWgOoSXDtFU5FOkPE9I/MKr1lon5hC5yFA1RykdC7iaiPmrVYjiLb+oHNA0WCWiUQbHl7EuRCYQEyjclZlAruqnOVkyhIlALvgszB8SZh1Rxfs7dYTtRCGBzAIS5gdR6z0mggNlCeKqQHcK5psc5VPeFNyni6J/FtKfxZVN4rpPPchc131MiXJxdMeKKQBOQpZ4pon+jK50t81UJclS6H1ro/RlQ8VUYnIVzhbCrknKU1LoxxTSd8wq/Wel+YVzJEf8AsqOvilyVLpHcU0h8woPWql9GVznVmd1TmwlyVLpPWqj9GVPWql9GVzSINJEpcrcXRniukP6MoRxbSmOrK514ISge0lyinSniqjvkKH1so/mFc6VUHyUc5hFOi9bKX5hVjiqmR3FzsKurB1mE5zJTo/WukN2fBU7iuifmFc7ky7GVAFPKU06H1qpfmFX610vo/qXPQpCXJTf+tdH8w/BV61UfzCudgqQfJRaKl0R4qpfmFRvFVKe4VzsK4SypdC7iyl+YUPrZS+jK5x26qPIKCpdD62Uvoyp62U/oyucyKwNEKdD62U/oyp62U/oyufhSNUTEOgPFlMj8WUPrVR/MK0BEhD1fsSmnGDK9UXFZ1TYuSy2AhykbItS3XdEqaNFJ1VjQIXNJ2QGACqdAVAEKnNJ5oDgKQEMHxUg+KJXAUAhRoKstPiiswmyNrpS8pHNG1Szej/oDCeiGz8q1YfWxfVoMABfKfoDfzRWn6+t9rF9Vr1tX4uDZPdpOKjGGVv7K8bOPwfXjHP7/AFv3L2S4t/JdX2Lxy4+bPG+On/x9T7Vzb5qab6PLnQDA9iuEzJopk81wu4uFITMnmryIgqFITcimRAoCSmEQ0K8kISZ0QTqwdVMoR/NKpEqAI5FXr4FENlEU4qb7Co72K1EOIRvsi3VE6ImomIpIVjZWohKiCUKKSNEQZOqKUWNSNEcHwKIMghGi3ELBCOFQRA6IoEmN1A4A7osuZTIUWiUDgTurUDCCjQ5KGytENlMs80TE2pqKBzVRCiLLgclIUG6KUANacpEFQNIGxTWpgc0borxY+UnkVbWmdQU8kHZC5DiAADkiEnkVEbUOINfAohMbJmVVEIcQjfZMa4IVBuiOBsqT5FUNlaHCEnyKnuKiIbIcIRondXkUG4R8kVmABkGUU+RVxKLJ5omMbDr4FWDpsrURPBJ8iqVq2kA6ocYUASVeTyRgtJ0CJFuMFZT4Iw3TVEoi9QoNCtoAO6rmrUUznHuJRXyVKYTEUojsr8x9IWwde9HVZzQS6k9p+1fp65DpatRd9H+Kg65QD9q11zWSmcdnw88Q760KY7cewfYlndes85FFFEEUUUQRRRRBAYKLMTzQqIm5XMHdXIQqIgQgc1ZcTzQK2mJU3MBoq1GjRxEeCs3FUfPPxX6H0V9E7ukW2uqvynqOqcGj4Lqrz0WMbbUJtbqjUbyzlZ5Z4R5W4+z8QFQ8gfeUTqryIAhfsz/Rh4mZzt//AFf5oR6NHE4GnyWPM/8AunzIaVl7vxnrqjTMkHyRddUcZLnT4yv2U+jHxNUaS51sz2T+4p9n6LuNF83V1SZTEGWTO/mVPzca8qzE/t+JOe8jUkg+aUfNfo3St0WO6N3WTTX64XAcZPuX5y5WjK48qTFLEfnQofahUU9hYKh23lUooQiiiiCKKKIIooogiig3UUxFg2y50ciV9mdCFqbTo3sGuGVzu1B8JK+NrVs3NMH84D619y8BWYsuDcMpgQDSauPqJqIh0aYuW/cZn2qhoEREOI8FS8+nVwUTpsq18CiUQ4BhCWSUxCd1FHCCnDKVUon7oVJwgJ3GnNHCpGis40BwPgkEEE6LKSH98oii9lCYVndC5E8Q7kaKy0eCg3RItwhQYEupTGp2TVThmEIux2gN0BVyEZpQVTmwikyEQUWUKhuiRaO5TxugTXc0o7olIlUW+CtWN0AZT4IXNJ5Jx2QoAyKHRGgfzRNgcJd4hXkA5K281aKzFgy+SmVGopRxY5BCgZOqe5ioM0Q4k5SNhKnuTiMqUd1BxVPkpr4FWN0SHEkK4RNYrIgwiwFFbt1SBZB8EKaRIQ5EAbKgUxzNEEQiJi0nyU5qKIjiiiiiLLgKQ1UoguGqQ1UoguGqQ1QbosnmgDsq4aqyIgzRBUDkqKtwgqNElAJOmyjCmZFVNnaUq8Xo96Aw/wCqK0HPrqx+ti+q4Xyt6A/801n+srfaxfVY2C9bV+LztsfyaLin8kVP7K8dOO/5cY9/f6n2r2L4p/JVQf1V46cefy34g/v1T7Vy9R7t9Md2gO6ivdxULZXDdu2VDdEhyxzUlLQJRVmCsGUsUQSfJXkA15qSQYRaRqlgVIVmFSWIooiA0SwKkSigImNBKWADIKJMyDwUyjwS0TNLA0QlklMgKjopsibLywUY2UIlER2QiyhuihABrzRohQCoskq2tlHARTiqmzQo8ijdFaHFWVXCikBDjKKBSAiAEImIoKiKApARYKIMzqZQmDs7aIChSFAogiinNSEVtAJKPIra0aFMhFomylfzUeQeCmUIFNVxKM0pOmitlMtOqCNbAVo1UBAKsbqsvtUynzQNG4RxolNlG2Z12RWYFCihGmiqCiYilqIgAqhEqUIlXBVsGuqC2thGoogiisAKZSi1o1XCrKVYBG6IRRWN1cBEBWu4ksxfcN4nQd86g9w9sLZwEFaiLinUpO7r2EK2M1Kmfh57XlF9vdVabxD2uIIPtWOd10/SPhxwzjPFKAbla2sY9i5hexHeLedMVKKKKKUIooogiiiiCKKKIIooogitneUAlE0a6aFB9MeirRP3nxJ0xFbf/wAoX76wH6Rfhvor0XDhfE6hGXNc6ezK1fubAF5e6f5U7dePa5F/5nqxtz96HXxKIbbrG5a9g1J5GEipMGSSsoSOaXXAczUwEiZibky40+c/Sw3wH+zU/wCVfOR3X0l6Vts59vgdVp0Z1jXf+lfNzl6mr8XBn5UoootlEUUUQRRRRBFFFEEUUUQQbqKKwJVo8jY8P2pvsbsqLSS59Zs/FfeOEWwtcJs7cf0dJo+pfGXRDhhxTjzC6LW5hmzOX2yxgYYHIAfBcHUTbr0x+1EQEB3TDzSzuuF1KUUOyqCgtU7ZWqcJCBaFyMN8VC2URM0WjUDNUUBFJmwpL9ynJL2kuKJiakpRM6vyUFOSjQuFE00wBKCAiAqKspRgaaoFu3QuTXNBGyW5uugRWYBCtTL5K4KJiKLVZJRuEFUiQ5FMiKVRJQVkUyKwddyqc4jmUVsMKQrURYLhqqhW7dC6UFwpCETPNEgiE7qSqQU5slA5kJiBxJQDCig3CZkHgosLUhSFIS00FzZKFzYROBnRVB5pZQVEUBSAllBQFslNgKQEsonIpkTCNVANVHIosM1RZEZEBVKcig5EJZqmSqTkUDIrDNUUK9k5FByK8isHVFCcigZFAIVyqTkUhbKgbBV7KbpyKRUzvKwNVYaAnIp6N+gP/NNZ/rK32sX1WNgvlT0B/wCaa0/WVvtYvqsbBexqn+LzNv5NBxSSMLqf2V46cfOI43x/T/72p9q9juKQPvXU9i8dOPhPHHEH99qfaufqXRp8tD84qnCUTxDlQK86PDskGUq8pRz5KT5KUUDqiiAyiFeZ3iq1QpI1lQgu0CikkbIUmQhRXLjpKmVCkgqxsikeCpRZQmtzIg3KVVPYqyYSylqSpOik+RSyl5kBcZ2CKfIqw2QpiYKC0k7o2u5Ksqnd3U3AOZUyoQ4EhMU2i0Gih1KiiWWtqtU1WouEoooryqbKUrmFSrMllDBJRQVVLVNgQlhYGoR5VcBRLQiuFQMprG9kJYXBlQNJTcisN15IpMdwiZCNQjRRFsYRRRVm1RYWWeasNjmo1WloRRRRAQGisCVQ2RAc0F5QFFZVIIrzKlEF5kxurQlJjO6EBKKKIIryqleZBJRB2iBEB2QgIFU5DJKsSgsbokCLMgtQ6ZDynVVmQ59wdlXL9Evlj0luH3WPFVK9p0ctG4BAcObpX4sWyfJfW/pFcPffbgw3onPZONQQOS+S3wHuaDMHdevqy5R2cGyKko6KKHdSFvTFeVVCOIG4VgTEaqE1JcKQmQJiQqOnJEAhSEcjwU32EoAURZP6wVFscwU8iNTKQl/uP2JbVkWNH5RdU6UxnIbp56KB9iej/hBw/gGhULMvXOzSPP8A/RfpoELnuj3BjgfBmG2pcTlpNJ8F0K8nb+Tvx7YIrmFWqqT4LNapFmS64L6ccuaMEoX7BJJiX436SuG/KODW3MAdU8kH2gf5L5OqNyuIJ9i+4ul/AW8RcA39J5gta57fcF8PPb7hrAO69PRN49nHsip7lqwJVRqjyw0GQummYCFITAPFQgDaCldrR5LhXlRwPYhUAYUhMgTCr2aomgKInCVRaQhSkTQqiEYBkcyTCeFZfu3ox4A5+MXeJuo/g6dMZHkaTOq+lmAbgyCvznoJ4eGA8D27nTmruL9RrEaBfpAECF5e7K8qd+rtAHCJSzumvSTusG6K8ypRE0ig0KiiIR3aIQkR5olPaikx3LLzMQFMyjt0OqIqVqiNJU1VunKEKkM+QQ1DoiAlU9hIS2keCpUV5dVeQ+SANVesSjLQFIBalouCsxO6qNZROGuioiET5UoooiSnAuMqi3SU4gBLdsgWoopzQpJVHXmrUQqAwpCPTwUkeCWgstlTLCMuA5KnOB8ktISNEKInRCosoGvkojgeCot1S4KClumUw6IIM7JJSNaZUc4jkjaR4K3MlVsojVTVO6tTq/YlrFNEoTqU4shLcwgylinNyjRBqmntQr6v2JYUorylQ6KJFZcymWETVCJUATqqyoiIVIKyqZUUKZUA5VUJgChCAMqtXlUyoByqoKPKptyQDlUyot1MqAQ3VGxuYqQrZ2Xx4oPRb0Cez0T2n6yt9rF9WDYL5V9AxpHRPafrK32tX1U3Vo9i9rV+NvK2/k0nFX5Lq+xePHHjP+m+P+d7Uj4r2H4q/JFf2D7V498ffy3xv+/VPtXN1Pl0afLn3NlxUyeSLmfaVbd15s5d3aDJHJVATolVkKjkFQEYa2NUWXzUyFOQHKzxCmVniEWQqZCnIDlb4qtEeQqZCnIVkUyJmVTKrBeWFMs8kzIplhBWUZVWUIjshQTKFIUVjdBbWqOp5kY2Vt3UWUU2jDgYTsoVqSo5HGAhoKmUBW3dWWyd05HGAx4KQiiFFbyeFBpnZFlPgjbsrVoCIUAB9qJW1slSBAynRMYZVuYo1uUoiVqKSpKKo0EJzXABANlEDQQULjGyDKTsplI3VoBBxnVFnHilqKkzS0GoY196IbKSoibJEDCuZQSrBU+FRKKp8wpPmFHIGNkQcAN0IPmqyE6ynIHmHirmUAaW7om7q8d4FqKKSpEVyqlSUBtd4okoHVMB0UT2gWpIVE6boZVOQMao5hoQNKJx0WgjTKtDT3RHvKk5VIiik+YUnzCjkIrEQqnzCgUxNpiLYmM4VTx3CrnD6oaaVdhYZ5SvhHirA7jhzHrywuKZpVKTyMpX3zAeIBhx2Xz36THAkm34itaUsqdmpHjC7emzqacu/F85QXOgalGyi55ADZJ2UB7eYjfkF1HADcFdxVhjMfpvqYU6uxlzlfBDZEld+WVd3PjjbQ22GvuBIOv5sErqsL6KOJMWo57XAr64nuuZT7K9O+jroP6NcP4es7vBcHtru0rUwW1a4ZXM/wBogr9HtcLscPpNp2tjb0aTRADGtAHwX5l6p8cafT9nDDG323RfDf1OPLk8q8I9FrpCxag2rTwMU2+FaQVuGehz0jO1GF2+vi53+S9QwIHZADeWUgIQdT23CPNfO5f6ibL7YPZj4TwrvLy0vfRG6Q7PU4RTcPFhJ/cuXvugXjXDLgsueHr5zR86jTkL1z60vHN3tKvsnvUmO/tAFX1f6iZxNzgrPwnhM1EvHa/6LOILBhfUwTEKQAmX01yd3YVbZx6xj2GYh7SF7W3OF2GJ0zTurK2fScMxL6Q2+C8+fTe4t4bu+IaHD3DmHWds2zmpcV6FIBxceRPuX2voXxLPrOU4cK/b5r1P0aOgx5W+T2tJldV0Y4C7iHjTDbYNLh1gefYFzLmGCIOY67Qv3/0XeExWxC8xurSijTEUnHxX22yeONvlcYuX0pTYKNBlFpGSmA0RzgK+arOC1pHzpchz6ryL5ZPRjH+IgQr6yAhzM8VRIjTZQsLrA5C8gt01KW1FKrIC/s6eI4fcWzz2H0y36l8G8a4Q7BOKsQsS0s6qrkDSvvXrDTcABJK+XPSX4TdYcRUsToUgKF22Xv8A62b/ACXZ02VTTn3YXFvw6DMws60w2rdNHVsNRx2a0ElYYEEFx1nZfb3oOcVcJ4xaVuF8awnDq2KSH21W4t2FxH9oiTqtOt6n6TTlu43SOk0x1GzhMvlew6LeIr+k19LBMQqgjTJS0W/wX0b+PMbYXUsBr027jrm5V6x0sOtLOmGWlnb0gNMrWNj3QEZb85rWsG0CAvyTf/qDjc4a9VTD77T8KRljGV9peX1t6HXSFXZmGF0W+TnH/JNqehx0iMb2cLtnHwDnf5L07zOB/GGPAOUzHxf/ALy4f/cHf/wd2Pwnr93k5jvo38eYFrXwGvWbz6hsrksX6P8AGMEZmvMLu7NvjWZp9S9lA8v7zKdT+1BWrxfhzCMaYW4lhdpc0wdQ6gw/XC9DT/qDGeUYbsKcPUfCkRH8ZeL9eycwwAJHhKxS0g6hepfSr6O/Rbd4Pe4tjGHtw21t6ZeHW1QUpMTqBuvNHjH71s4gvW4QC3Dg8iiHakj2r9M9K9U1ep6+evw+K67oMuhynCZaDUu0XR8B4BW4k4osrKk0ODqgLgRsJXOgdoFfSPo5cDfI7R+O3bPwtT8TK9bZlxxt5uMXL90w6xp2GHULamA1tOnEDxTs0Ic5VE6ryJnlNu/GKgebTdAd1JUUT2hoiiiipyWQbKKSpK0URQhUXQoHSgBwIOqpHVS5VZmhaju6qlW49kKsTYEGFZOiGVJU+AJ3HtRIDv70UqOQpzgeaAu0hRWGyNlY4lZirBJKZkULcqrypaOxcqEgKjuELynIlTiSpByJoc2ELiDsnJEEwqgo1CnJMgUkIjqIlDk805KoooorCnboS3Mjyypljms5y7rwWKZBRZfYiUSJsKIhSE1zEMQkzQDLKmRGoo5AMkKQjUVgEKTCNKd3ighMlVEqKIJAUUUQTKEJbqiURMALT4Ksp8ExREyXlPgrgJivL5oqTlPgplPgmKIF5T4KZT4JiiBeU+CmU+CYoi0F5T4Kw3TZGohIC0+CjW66o1EVQtCmWagIUV0+8UHop6BunRPZ/rav/Kvqdncb7F8segf/ADT2f62r/wAq+p6fcb7Avb0/1w8rb+TTcWfkmv7B9q8fOPGzxrjn9/qfavYPiz8k1/YPtXj5x24+u2ODl8vqfauPrvxh0afLQZFbGwUY2+P2q15k+XaqFDsrUUAEQ2V5PJSIVsRFFIlSCrT4TCKKQVIKzSiikFSCp5KoorA8VCPBRdrQGFIVwVIKJXkVxCklWNSgqFbd0RZ4BWGwdkFESqyI4CtACtu6kFWBC1FubJVBsK5VjUoC+aVShOiGUBQpljVQbKTrHJLpEja8EQpklVl8EbJnXZRyVDkUyJsKQnIBkRAQEUqlIipzcytTVE1YQyCihQEzqigITFIBoqLJKJSUQHIpkRSpKAQzUI8qJqJACY1stCqArDgBCC8imRTP5qZ/ApypNWmRTIqzHxRMJKjkVSsimRXKIbJyQDIrazVGrbunKwORTIjUUgMigEI1ICuKarUiFFWRIlTIrG6JQAyKZEaiBcQ4LFxnBrfiDCbnD7pgfSrsLSDyPJZpbJlWxji4aac1MTOM3CJi4fC3SJwRd8D8Q17KvTc2kXE0nxoWrmKTixy+4OlTo1tukbAXU+zSv6QPVVXDcr4x4g4dveGsUr2N9RdQrUnEQ8RI8QvX07I2xUuDPHhNvo30ZfSvuujWqzA8ZqPuMEqODWl5nIvQLhji/DeM8KpYnhN5SubaqARkeDHuXi+KmVwIK/Q+jfpu4m6M7kVMIxB9KlIL6FR0sf7uS+I9f+E+n9V/8urtk+m9L9d2dDMYbO+L11DwHENM+KMM0lfF/BH3QSzqU6beIsNf1ogF9IiPgv1bDvTe6NLq2D615cUXndnU7e/MvyPqfg31HXlOOMXD9F0ev9HsjldP3fIQ4QAfI7JbjlJdJLeYBgL56x/06uj/AA9rjZuuLwgSG9WBPvlfPnSt6cGOcVB9pgNP712h2eD2iujovgnrt+cY7u2LDqviLRqxmdU3L6C9JL0nsN6NsGuMJwavTvsbuWmmXUnAikDvqvODHcar41iFxd3NQ1K9Zxe9xO5KXiOLXGKXVWtc1X1alQy5z3SSsalSFQ+M6QNyfJfuvpHpGj0nTGvVHd+Vdf6ls67ZM5snBcLr41iFvZW7c9W4eKYETE819w8BcJ0uDOF7TDmhprNaDUc3mV+Uej70Tvw6mzHsUohlVwmjTeNQPFfvTgCQYgkaru37oy7ObVr49wbK8wVlsqur8lw8odSlEWQqFsBSoFE0wVTR4qy3wVoXEXSOXvXGdKPBbeNeEby07HyxomiY5rsC0hEzNIPMK2OfDK1M45RTz2vrGth93Vt64c2rSMFrhC3HB/Fd5whjNpilhULLq2cHtM+BX7T6QfRM59R3EOF0RH9PTaPrXzuZDi0cl6scN2ExnFxLhiZ1ZRMfp6n+j16SGF9LuDULe7r0bXiCmwCqyo8A1YG4X7QHgnR2edddx5LxdwDiO/4fv6F3ZXT7O4pODm1WGIX1f0XenpiWC0KVnxLZ/fKiw/j6ZAcT56L8e9e+Cct2c7+kn/6fofpnxHWMa9z72FKRKB3YXz1gvp29Ht9Rcbs3VnUnRvVBw+Mp2J+nD0bUKc0bi4rO8Op/91+fT8Ieqxl/GH1cevdLx8v35pgZuS0nFfHGEcD4TVxbG7+laWlIEgVniHHwA8V8kcd+n/bi16rh3DXGo4EGpWMZT4wvlfpE6YuJekm7fWxe/fXBdmFOYa32BfY+kfA2+NkbOsns8D1H4lw+XOOmX6n6S/pS33SxeVcLw7Pa4DTdDQT2quveK+cJzucfqVl5edDJO87Le8J8IX3FuK0LPD6T6tRx1eB2WjmV+0dN02roNcatcVEPzbfvz6zPll5ltui/gG5414gpUmsd8lpuDqtSNI8F9j4dhlHDbK3trcZaVJgYR4rU9H3R5ZdH+Ats6LM904B9at4u8F0uUeCw27Iyns214cMaC7ZAjeqA0XFyahURQFICcgKiKApATkBUUUUiFsoXNRKJyoLyqZUxRLtaC8qsCFcqHZAt7ZKrLCKVDqgBRFAUgKOSpeREBAhE/QoVK6IXiQESiKyV1aW9iyTslPS6IiwQhO6JSAl2mqU1RwkK4hQoADNVT2JmqoyUOIMiEs1TtfJAZlDiACFHI4ndU4BAtRFAUgIkKkKKKuQo7qgJVkSVACCqCFkBDCMnRCgBCWyUyAhQBEKIyJVQEVkKiIjRDl9qIRSEUBSAgGFIRQFICJDCiKApARYKiZkHgqIErUAoigKQEAqQigKQFTJWQwoigIS3XmqoRSJUy+1EwQ5AORSmztJp2VDSoIRd6Jegh/NVZfrKv/KvqZncb7F8s+gh/NVZfrKv/KvqZncb7F9Bp/rh4+38mk4pdmwqt5heP3HQnjXHD/4+p9q9gOKNMIqu8v3ryB46aRxrjo8L2ofrXH1v4Q6Om7+WjiB8VAEwDRQtXly76BlUyosqmVCklCRJRZVMqFKHZV5lMqmVJkTMpmUyqZVRKZkQ1CHKiGgRCiJUAg7q1TkSs6DdDKm6kJYpWN1SJrZUwGjQFVMlEGkgqurM8lIpRFkPkpkPklgWuJUO6jWkIshKi5AgSr7qsCFMspciESChgpgGiuFaJkLaSUQbzVhsK0tEiYJlGBCqmJBREQiqlFFEWpFFQdKKEuSlKK8qo6KblKxuiQA+SvP5FLkEoBKisbpcqystUDZ5oomFAIS5QgEK1FEuROSrKrGyiXKYVllW1glQCQr7qtEW1QthEOyhLkQ7SrLPJeVWNFFaR3VRQGFFFeoF5lMypRStQlFBsopspFFFFBSxuiQjdEiJRRRUTCECBhTMUOZTMiaMNQ1G5Hdw8guJ6ROjnDekCgRdUR8vAysrsABhdjmVQIO4J5q+Oc4zcK5YY5RUw+L+NeiDGuEa7nutn3NmNqtIT8VwlRvVvjuuG4cNl6CVbRlxSdSqtbUpHem4SCuD4m6C+G+J3VKnUNs67/nUm816UdVjl5cE6Zjw+NRULWzsTrtuqNZ5Gjj8V9A4z6Kl9SbOH4kyuI7IqHLHkuTrejbxdSeR1FFw5OFTdbRtwmFI15Q/KhVeXCSY9qtrsztx7yv1qw9Gfi27qNz06NNk6kvXecOeivQoVGVMYxBzgN6IZIUTvwwI15W+dsOwm7xi7bQtKDq1VxgBglfQvRP0ACwqUMUx2n+FaMzLd0QD5r9c4e4Cwfg6myjh9pTaObsoP1rftpAOB3hc2fU3FQ6cdUXeQqFu1lNoiABAaBAATCyVbXZpKteZlNy6Q5PNXlVqKaFZVcaQoopsoORQMhEqc7KptaIU5ohCHQrL5GyFRfuUC7t6d5bvo1mipSqNLXMcNCvnLpU9H11A1sRwBrquYl7rfTT2QvpAmQlinleXDc810a986/DHZrjLvTz8vcPuMMrmlcUnUazTBp1GpGbJJMB3sX3NxL0Z4BxY1wvLKn1jt6jWiT5r8sxr0VGVXVHYXiRa06ijU0A9678OpxlxZ63zV1zyTDiB7Tqq6x35x+K/X770ZeLKD8lOnb12jZ4qLFpejTxhUdHUUB7agW0bcVOGT8vNRxYdiOZOp+KoM6xzQGlzj4GZX7vhnor4i5p++N6y3JMxSghfpvCfQdw9w2+nVqW7L24Y2OsqDc+KynfjEVCcdUvn3gHoXxbjKtSqVKbrSzJ7VR4iQvqbgngfC+B8OFvYUQK0Q+s4DMfet5RtmW1FtOmxjaY/owIaE2A1cG3dy7Q7MNcY95E58ty/N5Nnn4pb+yERPl70L+0NFxRcuiZsJ7QUGikEDTX2I6dCpU7rCVMYoLJhWdAspuE3NTamR7Vkjh+5eBqGq3Eakv15K83mFt28N1joam6P1Vf9KnFW2k94UIPkt76tO+kKXU4feJAqFTUr3DTDzUWzdw/XZq1wekOwq5afxZ9qpMFww1EdWjVontU3JRqRuCPapiJov2XlULeyrOgULgQqXNllEQordodlQ1KXJaKiYRRCEiUQoklUoopuU2iiiii5QhEhCaYKJRFokjIoBqmZD5K8mnmouk2DII3QOBCZ1bvEK3NgBRchOvgr1REITolyWiE7olRCvclhUIlFlVQrWBIhUiI0VZVEyByqZVavKYlVsUBAKFzvFFyQOYXmG6lEALjtCkxunMsbiq3s03E8llW+B3NTvtj2qaRbXSfzSpBPIrdDhusfnwmN4YfGtYg+EJRbQ5VMvmt/6rZt7g/BT1V8Lg+9KQ5/nvKKD+aty/hd89mtJ5LHfw5dM5k+xTSYa3KqhZdTDrii2X0yAFjSQYc1zfMhRMSmgwrhMyKnCOSrUgMqmVFBkIsh8lKLChypmQ+SrKVNykGVTKjyqZUuUgy+amVHlUyqEAyq4VgSiyHyREghWBqoRBVtElEIW6Kmtl4KPKqDcrwCi70O9BLTotsx/wB5V/5V9TM7jfYvln0FP5r7P9ZV/wCVfUzO432L6DT/AFw8fb+TRcVfkWt7vtXkLx0D67Y8eRvKg+tevXFP5Hq+z968iOOv5Z43/fqn2rh6yf8Axw6uljs0Q2UUUXl27kUhQbojspiQKkKIhspuAMKQjUUSAhSEaiqAhSEainsAhWBO6JRQBLQqhGogHKFAIKJRBebwVtdrqhUSZ7BsyoqarVAMKxsrUVxR3UG6tWwSUFK8p8EeSFamxMoUyKIhsomUKAyqEyo7dUnIpFcKDdEptJbWkckeYBWqySliZx4qszTuVeQqdVmSxYbOyvq/JE0ZdESWFQrA1RKDdLQIbKKzyVJZSKKKJZSKKKJZHZbSiAlCN0wbLWJ7LWFzRGijNER2QqmUonuNRUNlaYz3RSKKla0spFFFEtIhsooNlFXkIooorWIpLlFFE5UiklyiiirORSKImqOUcpSFRRRBFAHTyhRENlMTRPdNjoJ9qIOJ309ypRW5yioFnMd4x4REoQADmkg+EyoonOSoQmd9VA0gaaqJjO6FSUzKmCJRKKIokqsw8VHd0patyWozMPFTMPFLUTkUZmHiheQRohUTkIoooombSiikqSoEBId5I88HkfagUS6VnGJM64zoAPcrkzIIB9iVMKZ1fnJxgVRxO5A9jZSvfp4xCMHMg6s54DS4lO+RERCbKeHNbG2wOvXANQ9Ww8vFbW3w2lZjs085jcqONEzbQ0MLr3BBaYHmtlQwBp/HOn2LatERDcoTFfGFPDDp4ba0u5TP/mT2U2MOjAD4omqzurwWuZ/9lXvKpRWstZ20lDDvEq5hTOiEg+JVGQrzqTKJpWu8lQvcREfFWopqJRRbqVN/fp5ljVcKt6p/Fws1RVnsmOzQ3PD+n4GZ81rbjDri2nMBpzXYJdRpMwwP8ZWcwmJcO57298fUoHTryXVV8OoVgQ5uV5WmucDfQc5zZc3wVJhLXnwVZT4K8rmvhzIjmjVQiFWybkVOZoq2tRY12Vwo0QiUWUGFSI7IZUcpEkKIsqoiClpUpllE1WlgciW6nOwTlFITl8lMvkjUUck0TU0KEOhMqiSEGUJdoUXyIQJraeYgDcrOtsDr3ImoMrPFaxj2Q1zWhxganyWXb4dcV4EZWciV0NnhdG1+Zr5rNOnZyCPEK3FEzTRUuHBoXvDvYs+lhVvSE9XJWa0QrSIV5FsY3SGZIRFoB5n2IlFoiyWtM7FHJHJGoossuCeSosJTVJTsWENgeaqI5yjlRTcJslzA4wW5h5oatjb1Ww+k0/2VkSpKjsnk0d3w2yoc1J2XyK1dzgVxbtLgC4eS7CULwHDafJRMQW4FrXtcQ/SPFGTAk7LsrjD6N2PwlMMHMgLR3+AVabibfttVeI1MoDuiNF4OqojLoVRp2UopzVjdVtCQpCJRLC2piBENktCEAqBoCtRLKRVBNQEKxuiZ3lZL0K9BQEdF9n+sq/8AKvqVncb7F8u+gv8AzXWf6yr/AMq+omdxvsX0Gn+uHj7fyaLir8lVfZ+9eRXHn8ssd/vlT7V668V/kqr7P3ryM47b/wBMMdP/AIyp9q4Os/rh2dL4aE94qoRhkkq8niF5bskuFaMtEbKoCiQEK0YaPBXkHgo7haiZkHgpkHgouQtRMyDwUyDwU2FqJmQeCmQeCdwtRHkHgpkb4KyaAoj6seCLqv8A5KiZQUom9V/8lEKTY1Cixj/OCIDRMfTaDsqyhLsRneCdCU0DME1KClETQCiyDwU2AG6YNlGsHgrIhLEG6KEI3RKRIUUUUSIpCinNKEhRQDVFAUppWVG0aKxsoiEhRRRBFFFFEyJCkKK4SJAkwVbDJRAK1IkKQoN0UBAMKQoqIKC4Vt3QQVeoQMVQhBMhGgiiiEgoIRLgUwGRCASrbugKFIUUQRRQbKK1ppFFOaihCKKKKs2IiA0Qq5SASo7hVKg1KkE/YIEZ1VZSpsC1GqY0Ky0ypsRRUARurUWIoooliJjO6FA0eCsCFNolFFJhSZUWikUhWN1cBLWIUTMg8FMg8FNimbFFCgAGyiWKIkKsiJXKiwnIpkTYUhLCohRG4CUo7qbBHQIcw8lHtcwQBmJ2C2mH4G6uWvq6NPIqYixhWFhUu6mrS1viugtMMoWhmJf4rLbRbTbFNoaPJQUzC0xhlUrcZKpXkKmUrVZSivKVMpVZlEqhCdyjylCWGVEyigqK8hUyxuq9ylHZCjyEqdX5J3KAiGyvq/JTIVrayuaiLIVRBCrMopSiiiWikUUUUTKYgLmyUJpg95uYJihEqspa6+whl1JawZuS0F5YVbN3bBDfJdeGEIalBtYQ9ocPNU4yOJbUzInDRbDE8FNszraI7M6wtYXkb7KsxS6oUIlE0SoR4KlAHN0QZE0yoooApCLRUWTsfrShSikQolCKKKKbAIC+CU2AgdTBdtqVFJsOYFhKyLOxrXZikwjxJ8Fm4ZgjrlwfVYG0wfiugZbttwGUwA0cwrxhPlDX2eE0rQBzmA1BzWwZvsiLZ3VBscltEUplAvclubJKbl8lIKlWiw2FcInAyqgoUEjRCmZZV9WPBWsopRHk8lMnkqpoGWVeRGGkKwCSqzEoosMgooR5VeQeCipKJyKZEWb2qZvalSUHIoGwUQkq4KmpTSlIVwVIKslg3+FW960jL2/FcxiGEVrFzgBIHNdoDHJBWpNrtio0Fp+KpxT3cA3bXdEBqt5iuAGiHVbcF7TqW+C0jRGnPnKrOMpXCkKFSFRNJCkKQpCJpIUhSFYGqFKhQ/jQjgKQ0ulWsp6D+gr/ADXWn6yr/wAq+pafcb7Avlz0GAB0X2cfSVf+VfUdPuN9gX0On+uHjbfyaLirXCq0fmz9a8qONeHnVeLcZcKgAddvOvtXqxxSIwqtB5R9a8w+LQfWbFnEn+NP5ea4Os/CIdfTdocWOGKmZ0VAVDwxUP8ASBb6QXE6+9WIK8qJt3TDnzwvUj8YEPqvU+kC6OArhvgVKHOerFT6QKxwvUj8YFv+r9vwViBpBU0NB6r1PpAqPDFQf0gXQaeBULQ7ZTRTnhwxU+kCL1XqfSBb8U9eZV5f6pShz/qvU+kCE8MVPpAujytQlmvNacRz44YfGtQSq9WX/nhdCGQrzAcinFW3Ojhh5+er9Vqn0v1rocwPIqtPAqkxSXO+q9T6QfFR3D1dggGYW/7PifgjAMaEwq1CXKVMEugZyz7Fi1bG4pf0RK7Q08x3I9ysU2//AKhKgcMWGmJcC0+BUzaTuu0qWVGoDmptcsK4wO3rDQFnsCgcu2RuJ9iaHGNtPNbWtw89rC6k+fLVa6ra1aAh4OnkVRNSAODtlREoWPaTDZKKdYQqUyq1FIKmypRSFIKNo0VvKJigQpGqZA81TmzshABujQ5SFcovQgT4KwpIU3RWpRQlXlP/AMCmU+Xv0QqQyeQWyw7Bql/RL87WEeKwAIPL3FdJw8A61dpPtU0iYpiN4ZqH+kCP1aqNGlQLftpwoWBXjFWb/Tn/AFbqH+kCnq1U+kC32SNypkHt9itUKxdtD6tVPpAr9XKn0gW/6sQqyt81FQ0aD1aqfSBX6t1B/SBb7K3zVimClQNCOG6h/pAr9Wqn0gW+DI5K48ZCmoGg9Wqn0gU9Wqn0gW/gKZVFQND6s1PpAp6t1B/SBbzJ5og3TZKgaA8NVD/SBQcNVB/SBb/KfAqiI5FTxgaL1bqfSNU9W6n0jVvBryRZT4JxgpofVup9I1T1bqfSNW+7PioADzTirctB6uPH9IFfq487VAt/B5aqBrncinFLQerdT6Rqnq3U+kaug6o+Crq3fmlOMJaP1ZqfSBT1YqfSBbvKfAqvcVExEDS+rL/pQFR4be0E9YDC3rWk7SFHU3OY/U7Ks1Q4qrNJ5adwYVZz5I69MirUBBJzIMh8FQUHQjDiQgynwPwRAGFXlCalCZVEwihUWynKCpXGkqlfKFUFTE2VJo2UQdZ/8kIgZEqSpC/dUDBROaSUJaQhUr6w+SvrT4BAQQqkoUPOfJE0yJS4PiPijBgRp8UKkSpxhUXx/wCyFzsyFSvOfJTOfJBKk+SIo3OhLylyfP4K80BRM0mpEXz7UAa9zsoGpUPaHZ39i3+D4b2esrNgxoCFHKJKlMLweGipWkEahbksBaG7AK50A5BXK1xmEKDYVwpKrXkFvjjKKlcKQq156KF0DxUz5RS4UhDn8ipn8iqygUISySp1jfFTrAlWKLYVGmHaKy8KB0nSSlSCDYEKur81ebyKmYeagBlVhk81JVh4HNWsA8ZToqy5tCmZmuVaclUB1Q8SqdTA5piB5CiZiPKaBlUyq9PH6irhRGUSAIhQbq3DVVtupuECUVZgpmHn8FHKALmgZswBafm8locWwjs5qDd9SFv367lCCYgCWplEyu4cS0lpEFuimaNlusZwlwDq1JunMc1pILWwd55rCZiJqU1Ky8kKlQ93xVwo5QVIIV5NJko4Cp2ymJifCKLAhWoNVcKZFKiYVzB5qj2gSNT4Qq0mpC15e7K1pnzW9wrCiA2rWbvqAVWE4QGsFetObkAFusomST7FpxlCSdABDRyCsTPkjkFUYC1iOwqFIUlT3FSrK5UzKvcVRdHiiBHVVCgMqEwgmyvMhzeR+CmbyPwUXAuFIVZvI/BXv4pcCQoNFCY5FVm8j8EuARMqlU+1XKXAkKQodFMw8VIkKQpIUlBIUhSVWbyKC4VZRrpurlVPkUWW1vZyk6LQ4tgbKhdUogtfzaNlvcxnmqedyAZPkq5JcFUouYcuzgdQUOVdNi+DtuKZqsaW1G6nTdc7UpOpPyuBBWK0F5VMqPq3eBUyHwKiZrymgZVA3VHlP/wImt1/9lEZRJQCDCEM1k6J8Af/AKIXa7CFZD0F9Bn+a+z/AFlX/lX1HT7jfYF8u+gyP+q+zHPrKun+6vqFhhjfYvotExOuHi7O+XZqOIaJq4XW0kCSY8F5s8Y8J4xT4oxf/Rd2Wm5c5rhTkETuvTqpTzsIktneAtVW4asq8l1EEnckFU26vmGGfF5hO4Wxhx7OGXRHnSKo8J4ye9hd17qZXpz6p2I/oB8Cp6qWXKiB7iuP6P2b/US8xhwpizTP3rvNP+7Kv1axb9GXv7Ir049VbMf0TfgVfqvZ/Qs+BVo6OT58y8x/VnFv0Ze/sihPDGLn/Vd7+yK9OvVez+hZ8Cq9VLM/0TfgVb6Q+fMPMb1Vxh22GXY9tIq28K4y0/ky6/ZlenHqpY86IPuKnqpY8qI94KfSH1FvMj1Xxnnhl1+yKnqvi/6Lu/2RXpv6qWf0TfgVPVSz+ib8Cn0ifny8yPVjGf0Tdfsyp6tYvzwu8B8qRXpv6qWP0A+BVjhazG1BsewqPocf+R86XmQOGcWI/Jd5+yKB3DGLfoq899Ir06PClmf6Fo9xU9VLP6FvwKfQ4+5855ierOLfoq7H+yKnqzi36MvP2RXp36qWf0LfgVPVWy+hb8Cqz0VeJPnS8xfVfGP0Xd/sirHDOLjfDLwH9UV6ceqtn9E34FWOFrMf0LPgVH0cnzpeY/qzi36Mvf2RU9V8Xdthl376RXpx6r2f0LPgVDwtZn+hb8Cn0cnzpeY/qri4/wBV3XupFX6sYt+jL39iV6bDhWzn8U360XqrZ/RD/eP+afRyfOl5jO4axUaNwy8H+yKTU4TxSo2HYVdun/uivT/1WtPoW/Aqeq1p9Cz4FW+khb6mXlfddHeJvBNLC7xpPMUitPX4Hx6i6PvRfO8xRK9aBwtZn+iaPZIVjhOxBnqhPtKfQ4T3mT6mXkiODsdn8jX/AOxKL1Px39DX/wCxK9bfVSy+jHxKr1Vsvoh8SonocY/GT6iXkp6m49+hr/8AYlD6n48P9TX/AOxK9bPVWx+jHxKv1Ssj/R/WVH0MT5lE9RMvJL1Qx79DX/7Eom8IY7OuDX/7Er1r9UbL6L6yrHCVkNqY+JT7fh7ojfTyUPCGOEfke/8A2BQ+p2O/oe//AGJXraeFLIj8WPiVXqjZfRD4lPt+Hut9S8lvU/HP0Pf/ALEqxwhjk/ke/wD2JXrT6q2X0Q+JVHhOxJ/Fj4lT9vx91PqHkyeEcc/RF/8AsSq9Ucc/RF9+wJXrOOErE/0Y+JU9UbL6IfEp9vx91o6l5MHhHHCPyRff/wAOQuhwDhfGaVs4Owq9afA0ivUU8JWQGlMe8lD6o2R3pD3OI/ekdFGPiSd8y80/VnFv0fc/syqPC+KE64bdE+VMr0t9UrEf0Q+A/wAlR4Ssp/FN+C0+l7I+dLzRPDGLDu4XdH/ZlW3hzF2b4Xd+6kV6W+qlkP6EfAqeqlmf6EfAqPpb7TJ86Xmn6t4s7/Vt4PbSKv1Zxb9H3X7Ir0q9U7L6FvwKnqnZfQt+BT6PX7o+dLzV9WcW/R91+yKnqzi0fk65/ZlelXqnZfQt+BU9U7L6FvwKfR6/c+dLzV9WsYG2GXJ/2ZVHhrGeeG3Tf9kV6Wt4Vsm/0Q+BUdwrZO/oh8Cn0ev3PnPNIcNYx+j7r9kUXqzi36Ouf2ZXpV6p2X0I+BU9UbL6EfAp9Ljj+J86Xmn6t4t+i7r9mVPVrFv0VdfsyvSz1RsvoR8Cp6qWQ06kfAp9PfhPzpeaXq3i36Lu/wBmVY4bxXnhl2PZTK9LPVOyP9E34FT1SsvoW/Ap9LJ8+XmoOG8U/Rt5+yKL1bxT9GXf7Mr0o9U7L6FvwKnqnZfQt+BT6WUfUS81PVnFf0ZdfsiiHDOKR+TLn9kV6VeqVl9E34FT1Ssvom/Ap9LKfnS81vVvFR/q26/ZFUeG8WP+rbof7Ir0q9UrL6Jv1qeqVl9E360+lk+dLzU9WsW/R13+zKv1bxf9GXf7Mr0q9U7If0TfgVPVWz+hHwKfTSfOl5r+rOK/oy7/AGZQnhnFZ/Jd3+zK9LPVOw+jHwH+Sg4QsTr1f1BPpfc+c80/VrFR/qu7/ZlQ8OYvkflwu8BjlSK9KzwlZN0FIH3f5KN4Vs9fwQHxCT0twfOeVNbhDHS+ofvTfbz+JKV6o49+ib79iV6uDhOybP4Ia85Kv1Tsvov/AFFZfSSfOl5R+qOOfom+/YlEOEsajXCb79iV6t+qVn+YPiVPVGz/ADB8Sr/Rwt9S8pPVLGf0TffsSp6pYz+ib79iV6t+qNn+YPiVPVGz/MHxKfRwfUvKT1Sxr9E337EqeqONfoi//YlerfqlZ/mD4lT1Rs/zB8Sqz0fsfUvKL1Qxv9E33/8ADlWOEsbA/JF/+wK9XPVGz/MHxKnqjZ/mD4lPo5PqXlJ6p43+iL/9iVTuEsbP+qL/APYlernqjZ/mD4lUeErMfMHxKfRyj6l5RDhDG5/JF/8AsSr9UMb/AERf/sSvVz1Tsvo/rKnqlY/Rj/eKfRyr9RLyi9Usc/RF9/8AwxU9Usc/RF9//DFer3qjZ/mD4lT1Rs/zB8Sn0cr/AFLyiHCONnfCL/8AYEKeqGN/oi//AGJXq4eErL6OfeVPVKy+i+sp9HJ9S8ozwhjf6Iv/ANiVPVHGv0Rf/sSvVz1Ssh/R/WVPVOz/ADB8Sn0cpjqfd5P+qOO/oi//AGJVjg/HJ1wi+/Yler/qnZ/mD4lT1Ssj/QtPnJU/R+59S8ssH4FxQPNWpht5APdNIrfDhzFWu/Jt4RHKkV6WnhGy+haPiVBwjZT+KHw/zUx0cQj6i3mp6vYr+jbz9kp6vYr+jbz9kV6WHhGyj8UPgEPqlZ/Qt+BV/pYU+dLzV9XcV/Rt5+yKr1cxb9G3fvpFelfqnZfQj4FT1TsfoR8Cn0ePufUS81fVzF/0ddj/AGRVHhvFjvh127/ZFelfqnZfRN+BU9UrL6JvwKj6WvEp+fMvNT1axT9GXf7MqerOK/ou7/ZlelfqnZD+ib8Cp6q2f0I+BT6aT50vNP1ZxX9G3P7Mqeq+KHfDLr3UyvS31Ssvoh8B/kqPCNlP4kfA/uUfS35k+dLzTHDGKjbDbsf7IqHhrFh/q26d/sivSz1RsvoR8Cp6pWQ/oR9aj6OP1KPnS80vVvFv0Xdj/ZlX6uYr+jbz9mvSwcJWU/im/BX6pWX0Q+A/yU/TSn50vNH1bxf9F3X7Mq/VnFTvhl1+yK9LPVKy+ib8Cp6pWX0TfgVP0snzpeaZ4axYbYZdH/ZFQcNYuf8AVly3zNMr0s9UrL6JvwKg4Ssvoh8P80+lk+dLzUPDOLAfk65Pl1ZS3cNYwf8AVV1+zK9MDwlZR+KHwCr1Ss/oW/ApHS+586Xmh6uYx+jLv9kVPVzF/wBGXnupFemPqjZfRD4BCeErIH8UPh/kn0mM+T50vM93DeLn/Vd4fbTKocM4sf8AVV2PbTK9MPVOy+hb8Cr9UrI/0I+BT6PX+pR86Xmf6rYt+jLof7Mqeq2L/o67/ZFemHqlZ/Qj4FT1Ss/oR8Cp+lg+dLzOdw1jH6Kuv2ZQerGM/ou7/ZlemnqlZfQj4FT1SsvoR8Cq/Q4/8k/Ol5lnhXFngtfhd3B/7srm8V4Bxq2fmpYVePa4/Nokr1ZHCdkN6I+BVt4UsZ/EgfEKPooTHUV2eSvqdj/6Hvj/AP45U9Tse/Q2IfsSvWz1Usvox8Sp6qWX0Y+JT6KET1DyW9T8c/Q9/wDsSqPCGOxpg9/+xK9afVOx+jHxKv1SsT/R/WU+hxnyj6i3kmOD8d/Q1/8AsSjbwdjpP5Hv/wBiV60+qNl9F9ZU9UbLlTj3lV+gxjvEpjfTyUqcF49lP+hr8D9SVm4PwLjNSqH1cJvmxyNE6r1dPCVlHcHvJVeqFg7ekD7CR+9Po5W+peYR4WxaIGG3gA5dUUTeFsYcAfvXde+kV6d+qln9C34FV6p2f0LfgVf6HH3V+dLzHHC2LDfDLseykVDwviv6MvP2RXpyOFbMf0LT7ip6rWn0DfgU+hx/5HzpeYo4XxYGfvZefsii9WsW/Rd7+yK9OPVa0+gb8Cp6r2f0LPgU+iwjzKPnS8x/VrFv0Xe/siq9VsWdr97L3X/uivTn1Xs/oWfAqvVSzOvVN+BT6LCfEnzpeYzuFMWn8l3h9tMqhwtizdfvVeD2UyvTr1Ts/oh8Cr9VbMf0LfgU+hw/eR855i+rOLfou9/ZFT1Zxb9F3v7Ir069V7P6FnwKnqvZ/Qs+BU/R6/c+dLzF9WcW/Rd7+yKIcNYtH5Lvf2RXpx6r2f0LPgVPVez+hZ8Cn0ev3PnS8xjwzi0/ku9/ZFV6s4t+i739kV6deq9n9Cz4FT1Xs/oWfAp9Hr9z50vMX1Yxc6DC7yfOkVPVTGP0Xc/syvTo8L2Z/oW/AqvVWx+gHwKfRa/c+dLzGdwvjP6Juv2ZVDhnGQPyVd/sivTr1VsfoB8Cp6p2J/oB8Cn0WE+JT86XmKeGcY54Xee6kVXq1i4/1Xe/sivTscKWTdqDfeCr9VbM/wBA34FR9Dj/AMj50vMMcNYvP5Lvf2RV+rWLfou8/ZFenfqpZ/Qt/wB0qeqln9C34FPocf8AkfOl5h+rWL/ou9/ZFWOGsW/Rd5+yK9O/VSz+hb/ulT1Us/oW/wC6U+hx/wCR86XmJ6tYt+jLz9kVTuGcXI0wy9H+yK9PPVWzH9C34FT1VsvoW/Aqfo68SfOeYQ4Yxg74beEfqitPjPAWMVhnpYXel3gKRXqr6q2Z/oW/AqDhSzG9Fp9xVZ6OUx1Ew8kvUvH/AND3/wCxKW7gziDMf9D3/wCxK9dfVOy+jHxKnqnZfRj4lVjo/dP1LyKHBnEH6HvvfRKscGcQc8Gvo8qJXrp6p2X0Y+JVHhSyH9GPiVP0WM9kT1LyO9TMd/Q2IfsSrbwXjrjAwe/J/UleuHqrZfRD4lUzhWyY6RSHxKfb8fdX6iX4R6FOCXuF9GFqb62qWtYVKk06ogiYj7F9IN1aFi2tlSthlptaAOWUCFmt2XoYYRrinNM3L//Z";

    let OLM_MENU_UI =
        null;


    // ============================================================
    // MENU UI v1.5.6 - PERSISTED LAYOUT, COUNTERS, LIVE CONTEXT
    // ============================================================
    // Kept separate from the three original Auto/Fake/Minutes settings.
    // Updating the UI cannot reset the existing working answer handlers.
    const OLM_MENU_VERSION = "1.5.8";
    const OLM_MENU_LAYOUT_KEY = "olm-auto-ui-layout-v155";
    const OLM_MENU_METRICS_KEY = "olm-auto-ui-metrics-v155";

    const OLM_MENU_TYPE_NAMES = Object.freeze({
        "single-choice": "Trắc nghiệm",
        "true-false": "Đúng / Sai",
        "fill-me": "Nhập đáp án",
        "two-list": "Nối hai danh sách",
        "group-list": "Phân nhóm",
        "drag-text": "Kéo thả điền trống",
        "select-text": "Danh sách thả xuống",
        "sort-list": "Sắp xếp thứ tự"
    });

    const OLM_MENU_LAYOUT = {
        mode: "hidden",
        beforeHiddenMode: "mini",
        x: null,
        y: null,
        launcherX: null,
        launcherY: null
    };

    const OLM_MENU_LIVE = {
        type: null,
        question: null,
        updatedAt: 0,
        lastResult: "Chưa thực hiện lượt nào"
    };

    const OLM_MENU_METRICS = Object.create(null);
    let OLM_MENU_METRICS_REVISION = 0;
    let OLM_MENU_METRICS_RENDERED = -1;
    let OLM_MENU_DRAG_BLOCK_CLICK = false;

    function getOLMMenuViewport() {
        const visible = window.visualViewport;
        const root = document.documentElement;
        const widths = [window.innerWidth, visible?.width, root?.clientWidth]
            .filter(size => Number.isFinite(size) && size > 0);
        const heights = [window.innerHeight, visible?.height, root?.clientHeight]
            .filter(size => Number.isFinite(size) && size > 0);
        return {
            width: Math.max(1, Math.floor(Math.min(...widths))),
            height: Math.max(1, Math.floor(Math.min(...heights)))
        };
    }

    function getOLMMenuSafeNumber(value, minimum = 0) {
        // JSON null must remain "not positioned", not become zero.
        if (value === null || value === undefined || value === "") {
            return null;
        }
        const number = Number(value);
        return Number.isFinite(number) && number >= minimum
            ? Math.floor(number)
            : null;
    }

    function loadOLMMenuLayout() {
        try {
            const saved = JSON.parse(
                localStorage.getItem(OLM_MENU_LAYOUT_KEY) || "null"
            );
            if (!saved || typeof saved !== "object") {
                return;
            }
            if (["mini", "full", "hidden"].includes(saved.mode)) {
                OLM_MENU_LAYOUT.mode = saved.mode;
            }
            if (["mini", "full"].includes(saved.beforeHiddenMode)) {
                OLM_MENU_LAYOUT.beforeHiddenMode = saved.beforeHiddenMode;
            }
            for (const key of ["x", "y", "launcherX", "launcherY"]) {
                OLM_MENU_LAYOUT[key] = getOLMMenuSafeNumber(saved[key]);
            }
        } catch (e) {
            warn("Không đọc được vị trí menu đã lưu:", e);
        }
    }

    function saveOLMMenuLayout() {
        try {
            localStorage.setItem(
                OLM_MENU_LAYOUT_KEY,
                JSON.stringify(OLM_MENU_LAYOUT)
            );
            return true;
        } catch (e) {
            warn("Không lưu được vị trí menu:", e);
            return false;
        }
    }

    function loadOLMMenuMetrics() {
        try {
            const saved = JSON.parse(
                localStorage.getItem(OLM_MENU_METRICS_KEY) || "{}"
            );
            for (const type of HANDLERS.map(h => h.type)) {
                const previous = saved?.[type] || {};
                const attempts = getOLMMenuSafeNumber(previous.attempts) ?? 0;
                const processed = Math.min(
                    attempts,
                    getOLMMenuSafeNumber(previous.processed) ?? 0
                );
                OLM_MENU_METRICS[type] = {
                    attempts,
                    processed,
                    failed: attempts - processed
                };
            }
        } catch (e) {
            warn("Không đọc được thống kê menu:", e);
        }
        for (const type of HANDLERS.map(h => h.type)) {
            OLM_MENU_METRICS[type] ||= {
                attempts: 0,
                processed: 0,
                failed: 0
            };
        }
    }

    function saveOLMMenuMetrics() {
        try {
            localStorage.setItem(
                OLM_MENU_METRICS_KEY,
                JSON.stringify(OLM_MENU_METRICS)
            );
            return true;
        } catch (e) {
            warn("Không lưu được thống kê menu:", e);
            return false;
        }
    }

    function resetOLMMenuMetrics() {
        for (const type of HANDLERS.map(h => h.type)) {
            OLM_MENU_METRICS[type] = {
                attempts: 0,
                processed: 0,
                failed: 0
            };
        }
        OLM_MENU_METRICS_REVISION++;
        OLM_MENU_LIVE.lastResult = "Đã đặt lại thống kê";
        saveOLMMenuMetrics();
        updateOLMMenuStatus();
    }

    function trackOLMMenuHandlerAttempt(type, succeeded) {
        const entry = OLM_MENU_METRICS[type];
        if (!entry) {
            return;
        }
        entry.attempts++;
        if (succeeded) {
            entry.processed++;
        } else {
            entry.failed++;
        }
        OLM_MENU_LIVE.lastResult =
            (OLM_MENU_TYPE_NAMES[type] || type) +
            (succeeded ? ": đã xử lý" : ": chưa hoàn tất");
        OLM_MENU_METRICS_REVISION++;
        saveOLMMenuMetrics();
        updateOLMMenuStatus();
    }

    function rememberOLMMenuCurrent(context) {
        if (context) {
            OLM_MENU_LIVE.type = context.type || null;
            const question = getContextQuestionNumber(context);
            OLM_MENU_LIVE.question =
                Number.isFinite(question) && question > 0
                    ? question : null;
        } else {
            OLM_MENU_LIVE.type = null;
            OLM_MENU_LIVE.question = null;
        }
        OLM_MENU_LIVE.updatedAt = Date.now();
    }

    function refreshOLMMenuLivePanel(root) {
        const menu = root.getElementById("menu");
        const isExpanded = menu &&
            !menu.classList.contains("hidden") &&
            !menu.classList.contains("minimized");
        if (!isExpanded) {
            return;
        }

        // The normal auto loop already detects every current question.
        // When Auto is off, do a capped 2.8-second check only while expanded.
        if (!busy && Date.now() - OLM_MENU_LIVE.updatedAt >= 2800) {
            try {
                const detected = detectCurrentHandler();
                rememberOLMMenuCurrent(detected?.context || null);
            } catch (e) {
                rememberOLMMenuCurrent(null);
                warn("Không cập nhật được loại câu trên menu:", e);
            }
        }

        const typeLabel = root.getElementById("olm-current-type");
        const questionLabel = root.getElementById("olm-current-question");
        const resultLabel = root.getElementById("olm-last-result");
        if (typeLabel) {
            typeLabel.textContent = OLM_MENU_LIVE.type
                ? (OLM_MENU_TYPE_NAMES[OLM_MENU_LIVE.type] || OLM_MENU_LIVE.type)
                : "Chưa nhận diện (kiểm tra API / DOM)";
        }
        if (questionLabel) {
            questionLabel.textContent = OLM_MENU_LIVE.question
                ? "Câu " + OLM_MENU_LIVE.question
                : "Chưa xác định";
        }
        if (resultLabel) {
            resultLabel.textContent = OLM_MENU_LIVE.lastResult;
        }
        if (OLM_MENU_METRICS_RENDERED !== OLM_MENU_METRICS_REVISION) {
            renderOLMMenuMetrics(root);
        }
    }

    function renderOLMMenuMetrics(root) {
        const container = root.getElementById("olm-metrics-rows");
        const summary = root.getElementById("olm-metrics-summary");
        if (!container || !summary) {
            return;
        }
        let allAttempts = 0;
        let allProcessed = 0;
        for (const handler of HANDLERS) {
            const entry = OLM_MENU_METRICS[handler.type];
            allAttempts += entry.attempts;
            allProcessed += entry.processed;
            const row = root.getElementById("olm-metric-" + handler.type);
            if (!row) {
                continue;
            }
            const attempted = row.querySelector("[data-metric='attempts']");
            const processed = row.querySelector("[data-metric='processed']");
            const failed = row.querySelector("[data-metric='failed']");
            if (attempted) attempted.textContent = String(entry.attempts);
            if (processed) processed.textContent = String(entry.processed);
            if (failed) failed.textContent = String(entry.failed);
        }
        summary.textContent =
            "Đã xử lý " + allProcessed + " / " + allAttempts + " lượt chạy";
        OLM_MENU_METRICS_RENDERED = OLM_MENU_METRICS_REVISION;
    }

    function getOLMMenuMetricsSnapshot() {
        const snapshot = {};
        for (const handler of HANDLERS) {
            snapshot[handler.type] = {
                ...OLM_MENU_METRICS[handler.type]
            };
        }
        return snapshot;
    }

    // ============================================================
    // STARTUP VISIBILITY GUARD - NEVER AUTO-OPEN THE MENU
    // ============================================================
    // v1.5.5 restored saved "full"/"mini" straight into the page.
    // It covered OLM questions after each navigation or refresh.
    // Restore the preferred layout, but show only the small launcher
    // until the learner explicitly presses it in this page session.
    // Other settings (auto, fake time, minutes) are NOT modified.
    function prepareOLMMenuClosedStartup() {
        const previousMode = OLM_MENU_LAYOUT.mode;
        const previousOpenMode = OLM_MENU_LAYOUT.beforeHiddenMode;

        if (previousMode === "full" || previousMode === "mini") {
            // Save what the user was editing before a reload.
            OLM_MENU_LAYOUT.beforeHiddenMode = previousMode;
        } else if (
            previousOpenMode !== "full" &&
            previousOpenMode !== "mini"
        ) {
            // Invalid legacy settings must not auto-expand the menu.
            OLM_MENU_LAYOUT.beforeHiddenMode = "mini";
        }

        // Always hide the large/compact panel for a fresh page load.
        // The separate, movable avatar launcher remains available.
        OLM_MENU_LAYOUT.mode = "hidden";

        // Persist the safe startup state for reloads and navigation.
        // Keeping the existing key preserves previously saved drag
        // positions, counters, and the user's preferred open mode.
        saveOLMMenuLayout();
        return {
            mode: OLM_MENU_LAYOUT.mode,
            reopenAs: OLM_MENU_LAYOUT.beforeHiddenMode
        };
    }

    loadOLMMenuLayout();
    prepareOLMMenuClosedStartup();
    loadOLMMenuMetrics();

    function saveMenuConfig() {
        try {
            localStorage.setItem(
                UI_STORAGE_KEY,
                JSON.stringify({
                    auto:
                        CONFIG.auto,

                    fake:
                        CONFIG.fakeTimeEnabled,

                    minutes:
                        CONFIG.fakeTotalMinutes
                })
            );

            return true;

        } catch (
            e
        ) {
            warn(
                "Không lưu được menu config:",
                e
            );

            return false;
        }
    }

    function menuToast(
        message
    ) {
        const toast =
            OLM_MENU_UI
                ?.shadowRoot
                ?.getElementById(
                    "toast"
                );

        if (
            !toast
        ) {
            return;
        }

        toast.textContent =
            message;

        toast.classList.add(
            "show"
        );

        clearTimeout(
            menuToast.__timer
        );

        menuToast.__timer =
            setTimeout(
                () =>
                    toast.classList.remove(
                        "show"
                    ),
                1600
            );
    }

    function updateOLMMenuStatus() {
        const root =
            OLM_MENU_UI
                ?.shadowRoot;

        if (
            !root
        ) {
            return;
        }

        const auto =
            root.getElementById(
                "auto"
            );

        const fake =
            root.getElementById(
                "fake"
            );

        const minutes =
            root.getElementById(
                "minutes"
            );

        const status =
            root.getElementById(
                "status"
            );

        const timeRemaining =
            root.getElementById(
                "timeRemaining"
            );

        const dot =
            root.querySelector(
                ".status-box .dot"
            );

        const field =
            root.querySelector(
                ".field"
            );

        auto?.classList.toggle(
            "on",
            CONFIG.auto
        );

        fake?.classList.toggle(
            "on",
            CONFIG.fakeTimeEnabled
        );

        auto?.setAttribute("aria-checked", String(CONFIG.auto));
        fake?.setAttribute("aria-checked", String(CONFIG.fakeTimeEnabled));

        field?.classList.toggle(
            "disabled",
            !CONFIG.fakeTimeEnabled
        );

        if (
            minutes &&
            root.activeElement !==
                minutes
        ) {
            minutes.value =
                String(
                    CONFIG.fakeTotalMinutes
                );
        }

        let stateText =
            "Sẵn sàng";

        if (
            !CONFIG.auto
        ) {
            stateText =
                "Auto đang tắt";

        } else if (
            FAKE_EXAM.waitingKey
        ) {
            stateText =
                "Chờ giờ thực";

        } else if (
            busy
        ) {
            stateText =
                "Đang xử lý";
        }

        if (!CONFIG.auto && CONFIG.fakeTimeEnabled && FAKE_EXAM.startedAt) {
            stateText = "Auto tạm dừng";
        }

        if (
            status
        ) {
            status.textContent =
                stateText;

            status.classList.toggle(
                "off",
                !CONFIG.auto
            );
        }

        dot?.classList.toggle(
            "off",
            !CONFIG.auto
        );

        if (
            timeRemaining
        ) {
            if (
                !CONFIG.fakeTimeEnabled
            ) {
                timeRemaining.textContent =
                    "OFF";

            } else if (
                FAKE_EXAM.targetEndAt
            ) {
                timeRemaining.textContent =
                    formatDuration(
                        FAKE_EXAM.targetEndAt -
                        Date.now()
                    );

            } else {
                timeRemaining.textContent =
                    `${CONFIG.fakeTotalMinutes}:00`;
            }
        }
        const elapsed = root.getElementById("olm-fake-elapsed");
        const deadline = root.getElementById("olm-fake-deadline");
        const pending = root.getElementById("olm-fake-waiting");
        if (elapsed) {
            elapsed.textContent = FAKE_EXAM.startedAt
                ? formatDuration(Date.now() - FAKE_EXAM.startedAt)
                : "Chưa bắt đầu";
        }
        if (deadline) {
            deadline.textContent = FAKE_EXAM.targetEndAt
                ? new Date(FAKE_EXAM.targetEndAt).toLocaleTimeString("vi-VN")
                : "Khi gặp câu đầu tiên";
        }
        if (pending) {
            pending.textContent = FAKE_EXAM.waitingKey
                ? "Đợi " + formatDuration(FAKE_EXAM.waitingUntil - Date.now())
                : CONFIG.fakeTimeEnabled ? "Theo thời gian thực" : "OFF";
        }
        refreshOLMMenuLivePanel(root);
    }

    function readMinutesFromMenu() {
        const input =
            OLM_MENU_UI
                ?.shadowRoot
                ?.getElementById(
                    "minutes"
                );

        const value =
            Number(
                input?.value
            );

        return clampNumber(
            Number.isFinite(
                value
            )
                ? Math.round(
                    value
                )
                : 30,
            1,
            999
        );
    }


    const OLM_MENU_V155_CSS = `
/* =============================================================
   OLM UI 1.5.6: Mobile-first nonblocking floating control panel
   ============================================================= */
:host {
  --olm-ui-gold: #ffd65b;
  --olm-ui-edge: #7d581f;
}
.menu {
  position: fixed !important;
  right: auto !important;
  width: min(446px, calc(100vw - 20px)) !important;
  min-height: 0 !important;
  max-height: min(88dvh, 760px) !important;
  border-radius: 20px !important;
  border: 1px solid var(--olm-ui-edge) !important;
  overflow-y: auto !important;
  overflow-x: hidden !important;
  scrollbar-width: thin;
  scrollbar-color: #695022 transparent;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}
.menu .hero {
  height: 180px !important;
}
.menu .topbar {
  top: 11px;
  left: 13px;
  right: 13px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
.menu .topbar:active { cursor: grabbing; }
.menu .avatar {
  width: 46px;
  height: 46px;
  flex-basis: 46px;
}
.menu .admin-chip { padding: 5px 9px; }
.menu .admin-name { font-size: 12px; }
.menu .window-actions { gap: 5px; }
.menu .win-btn {
  width: 35px;
  height: 35px;
  font-size: 21px;
}
.menu .brand {
  bottom: 13px;
  left: 15px;
  max-width: 68%;
}
.menu .brand-main {
  font-size: 43px;
  letter-spacing: -2px;
}
.menu .brand-sub {
  font-size: 19px;
  margin-top: 4px;
}
.menu .badge {
  font-size: 11px;
  margin-top: 9px;
  padding: 5px 9px;
}
.menu .hero-art {
  width: 48%;
  opacity: .62;
}
.menu .hero-img { object-position: 50% 24%; }
.menu .body { gap: 9px; padding: 12px; }
.menu .card { padding: 12px; border-radius: 14px; }
.menu .icon {
  width: 40px;
  height: 40px;
  flex-basis: 40px;
  font-size: 20px;
  border-radius: 11px;
}
.menu .row { gap: 9px; }
.menu .title { font-size: 15px; }
.menu .desc { font-size: 12px; }
.menu .status-row { min-height: 38px; font-size: 12px; }
.menu .status-box { margin-top: 10px; padding: 0 10px; }
.menu .pill { font-size: 11px; padding: 4px 8px; }
.menu .chip { font-size: 11px; padding: 4px 7px; }
.menu .field { height: 43px; margin-top: 8px; }
.menu .field input { font-size: 17px; }
.menu .note { font-size: 11px; }
.menu .actions { gap: 8px; }
.menu .btn { height: 45px; font-size: 13px; border-radius: 12px; }
.menu .admin-footer { font-size: 11px; }
.menu .status-row.ui-context-row {
  gap: 8px;
  align-items: flex-start;
  padding: 9px 0;
}
.menu .ui-context-key { white-space: nowrap; color: #d9c9a9; }
.menu .ui-context-value {
  margin-left: auto;
  text-align: right;
  overflow-wrap: anywhere;
  max-width: 68%;
  color: #ffdd8d;
  font-weight: 650;
}
.menu .ui-metric-heading {
  display: grid;
  grid-template-columns: minmax(0,1fr) repeat(3,41px);
  gap: 6px;
  margin-top: 8px;
  font-size: 10px;
  color: #aaa092;
}
.menu .ui-metric-item {
  display: grid;
  grid-template-columns: minmax(0,1fr) repeat(3,41px);
  gap: 6px;
  padding: 7px 0;
  align-items: center;
  border-bottom: 1px solid #4f3b1a;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.menu .ui-metric-item:last-child { border-bottom: none; }
.menu .ui-metric-label { min-width: 0; overflow-wrap: anywhere; }
.menu .ui-metric-number { text-align: center; font-weight: 800; }
.menu .ui-metric-number[data-metric="processed"] { color: #77e69b; }
.menu .ui-metric-number[data-metric="failed"] { color: #ffad94; }
.menu .ui-metric-tools { display: flex; gap: 7px; margin-top: 10px; }
.menu .ui-small-btn {
  border: 1px solid #8f6c32;
  background: #1c170f;
  color: #ffe2a4;
  border-radius: 9px;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.menu .ui-small-btn:focus-visible,
.menu .ui-small-btn:active { outline: 2px solid #ffd65b; }
.menu .ui-small-summary { color: #ffe09c; margin-top: 9px; font-size: 12px; }
.menu .ui-small-help { color: #aaa297; font-size: 11px; line-height: 1.4; }
.menu .ui-drag-hint { color: #b1a28a; font-size: 11px; margin: 0 2px; }
/* Real-time timeline uses existing dark/gold UI without a popup. */
.menu .ui-clock-helper { font-size:11px; line-height:1.5; color:#c4ae88; }
.menu .ui-time-reset { margin-top:10px; }
.menu .ui-time-row { min-height:34px; }
.menu .ui-time-row .ui-context-value { font-variant-numeric:tabular-nums; }
/* A compact dock that never becomes a full-screen mobile overlay. */
.menu.minimized {
  width: min(267px, calc(100vw - 18px)) !important;
  height: 61px !important;
  min-height: 0 !important;
  max-height: 61px !important;
  overflow: hidden !important;
  border-radius: 15px !important;
}
.menu.minimized .body { display: none !important; }
.menu.minimized .hero { height: 60px !important; }
.menu.minimized .avatar {
  width: 37px;
  height: 37px;
  flex-basis: 37px;
}
.menu.minimized .topbar { top: 11px; left: 10px; right: 8px; }
.menu.minimized .identity { gap: 0; }
.menu.minimized .brand {
  position: absolute;
  top: 50%;
  bottom: auto;
  left: 57px;
  width: 100px;
  max-width: 100px;
  transform: translateY(-50%);
}
.menu.minimized .brand-main {
  font-size: 17px;
  letter-spacing: -.5px;
}
.menu.minimized .brand-sub {
  font-size: 10px;
  margin-top: 3px;
  letter-spacing: 0;
}
.menu.minimized .win-btn {
  width: 31px;
  height: 31px;
  font-size: 20px;
}
.menu.minimized .hero-art,
.menu.minimized .badge,
.menu.minimized .admin-chip { display: none !important; }
.menu.hidden { display: none !important; }
.launcher {
  right: 13px;
  bottom: 18px;
  width: 54px;
  height: 54px;
  padding: 3px;
  touch-action: none;
}
.launcher:after { right: 41px; top: 9px; }
@media (max-width: 560px) {
  .menu {
    width: min(420px, calc(100vw - 16px)) !important;
    max-height: min(86dvh, 710px) !important;
    border-radius: 16px !important;
  }
  .menu .hero { height: 153px !important; }
  .menu .brand-main { font-size: 35px; }
  .menu .brand-sub { font-size: 15px; }
  .menu .hero-art { width: 43%; }
  .menu .badge { display: none; }
  .menu .admin-chip { display: none; }
  .menu .body { padding: 10px; }
  .menu .title { font-size: 14px; }
  .menu .desc { font-size: 11.5px; }
  .menu.minimized { width: min(267px, calc(100vw - 18px)) !important; }
  .menu.minimized .hero { height: 60px !important; }
  .menu.minimized .brand-main { font-size: 17px; }
  .menu.minimized .brand-sub { font-size: 10px; }
}
@media (max-width: 340px) {
  .menu .switch { width: 54px; flex-basis: 54px; }
  .menu .switch.on i { left: 26px; }
  .menu .ui-metric-heading,
  .menu .ui-metric-item { grid-template-columns: minmax(0,1fr) repeat(3,30px); }
}
@media (prefers-reduced-motion: reduce) {
  .menu { transition: none !important; }
}
`;

    function clampOLMMenuPosition(element, x, y) {
        const viewport = getOLMMenuViewport();
        const rectangle = element.getBoundingClientRect();
        const width = Math.min(rectangle.width || 55, viewport.width);
        const height = Math.min(rectangle.height || 55, viewport.height);
        return {
            x: Math.max(0, Math.min(viewport.width - width, x)),
            y: Math.max(0, Math.min(viewport.height - height, y))
        };
    }

    function setOLMMenuElementPosition(element, x, y) {
        if (!element) {
            return null;
        }
        const position = clampOLMMenuPosition(element, x, y);
        element.style.left = position.x + "px";
        element.style.top = position.y + "px";
        element.style.right = "auto";
        element.style.bottom = "auto";
        return position;
    }

    function syncOLMMenuMode(persist = true) {
        const root = OLM_MENU_UI?.shadowRoot;
        const menu = root?.getElementById("menu");
        const launcher = root?.getElementById("launcher");
        const minimize = root?.getElementById("minimize");
        if (!menu || !launcher) {
            return;
        }

        const mode = OLM_MENU_LAYOUT.mode;
        menu.classList.toggle("hidden", mode === "hidden");
        menu.classList.toggle("minimized", mode === "mini");
        launcher.classList.toggle("show", mode === "hidden");
        // Accessibility state follows the actual visible surface.
        menu.setAttribute("aria-hidden", mode === "hidden" ? "true" : "false");
        launcher.setAttribute("aria-expanded", mode === "hidden" ? "false" : "true");
        launcher.setAttribute("aria-hidden", mode === "hidden" ? "false" : "true");
        if (minimize) {
            minimize.textContent = mode === "mini" ? "+" : "−";
            minimize.title = mode === "mini" ? "Mở rộng" : "Thu gọn";
            minimize.setAttribute("aria-label", minimize.title);
        }

        // The browser can change from portrait to landscape between sessions.
        const viewport = getOLMMenuViewport();
        // Do not measure the hidden panel: display:none has zero size.
        // Measuring it at startup would overwrite the user's saved
        // position with a bogus value near the right screen edge.
        if (mode !== "hidden") {
            const menuRect = menu.getBoundingClientRect();
            const menuX = OLM_MENU_LAYOUT.x == null
                ? viewport.width - menuRect.width - 10
                : OLM_MENU_LAYOUT.x;
            const menuY = OLM_MENU_LAYOUT.y == null
                ? 10
                : OLM_MENU_LAYOUT.y;
            const finalMenuPosition = setOLMMenuElementPosition(
                menu, menuX, menuY
            );
            if (finalMenuPosition) {
                OLM_MENU_LAYOUT.x = Math.round(finalMenuPosition.x);
                OLM_MENU_LAYOUT.y = Math.round(finalMenuPosition.y);
            }
        }

        const launchRect = launcher.getBoundingClientRect();
        const launcherX = OLM_MENU_LAYOUT.launcherX == null
            ? viewport.width - Math.max(launchRect.width, 54) - 14
            : OLM_MENU_LAYOUT.launcherX;
        const launcherY = OLM_MENU_LAYOUT.launcherY == null
            ? viewport.height - Math.max(launchRect.height, 54) - 22
            : OLM_MENU_LAYOUT.launcherY;
        const finalLauncherPosition = setOLMMenuElementPosition(
            launcher,
            launcherX,
            launcherY
        );
        if (finalLauncherPosition) {
            OLM_MENU_LAYOUT.launcherX = Math.round(finalLauncherPosition.x);
            OLM_MENU_LAYOUT.launcherY = Math.round(finalLauncherPosition.y);
        }
        if (persist) {
            saveOLMMenuLayout();
        }
    }

    function setOLMMenuMode(mode) {
        if (!["mini", "full", "hidden"].includes(mode)) {
            return false;
        }
        if (mode === "hidden") {
            if (OLM_MENU_LAYOUT.mode !== "hidden") {
                OLM_MENU_LAYOUT.beforeHiddenMode = OLM_MENU_LAYOUT.mode;
            }
        } else {
            OLM_MENU_LAYOUT.beforeHiddenMode = mode;
        }
        OLM_MENU_LAYOUT.mode = mode;
        syncOLMMenuMode();
        updateOLMMenuStatus();
        return true;
    }

    function installOLMMenuDrag(handle, element, kind) {
        if (!handle || !element) {
            return;
        }
        let pointer = null;

        handle.addEventListener("pointerdown", event => {
            if (event.pointerType === "mouse" && event.button !== 0) {
                return;
            }
            if (
                kind === "menu" &&
                event.target?.closest?.(
                    "button,input,textarea,select,.window-actions,.switch"
                )
            ) {
                return;
            }
            const rectangle = element.getBoundingClientRect();
            pointer = {
                id: event.pointerId,
                firstX: event.clientX,
                firstY: event.clientY,
                originalX: rectangle.left,
                originalY: rectangle.top,
                moved: false
            };
            try {
                handle.setPointerCapture(event.pointerId);
            } catch {}
        });

        handle.addEventListener("pointermove", event => {
            if (!pointer || event.pointerId !== pointer.id) {
                return;
            }
            const dx = event.clientX - pointer.firstX;
            const dy = event.clientY - pointer.firstY;
            if (!pointer.moved && Math.hypot(dx, dy) < 7) {
                return;
            }
            pointer.moved = true;
            event.preventDefault();
            const position = setOLMMenuElementPosition(
                element,
                pointer.originalX + dx,
                pointer.originalY + dy
            );
            if (position && kind === "menu") {
                OLM_MENU_LAYOUT.x = Math.round(position.x);
                OLM_MENU_LAYOUT.y = Math.round(position.y);
            }
            if (position && kind === "launcher") {
                OLM_MENU_LAYOUT.launcherX = Math.round(position.x);
                OLM_MENU_LAYOUT.launcherY = Math.round(position.y);
                OLM_MENU_DRAG_BLOCK_CLICK = true;
            }
        }, { passive: false });

        const finish = event => {
            if (!pointer || event.pointerId !== pointer.id) {
                return;
            }
            if (pointer.moved) {
                saveOLMMenuLayout();
                if (kind === "launcher") {
                    // Some browsers do not synthesize a click after a drag.
                    // Do not accidentally swallow the user's next real tap.
                    setTimeout(() => {
                        OLM_MENU_DRAG_BLOCK_CLICK = false;
                    }, 380);
                }
            }
            try {
                if (handle.hasPointerCapture(event.pointerId)) {
                    handle.releasePointerCapture(event.pointerId);
                }
            } catch {}
            pointer = null;
        };
        handle.addEventListener("pointerup", finish);
        handle.addEventListener("pointercancel", finish);
    }

    function installOLMMenuExtraControls(root) {
        const supportContainer = root.querySelector(".chips");
        if (supportContainer) {
            supportContainer.textContent = "";
            for (const handler of HANDLERS) {
                const chip = document.createElement("span");
                chip.className = "chip";
                chip.textContent =
                    OLM_MENU_TYPE_NAMES[handler.type] || handler.type;
                supportContainer.appendChild(chip);
            }
        }

        const footerVersion = root.querySelector(".admin-footer .version");
        if (footerVersion) {
            footerVersion.textContent = "v" + OLM_MENU_VERSION;
        }
        const heroImage = root.querySelector(".hero-img");
        if (heroImage) {
            // Reuse the already bundled mascot; never request a broken image URL.
            heroImage.src = OLM_MENU_MASCOT;
            heroImage.alt = "Trang trí menu OLM";
            heroImage.onerror = () => heroImage.remove();
        }

        for (const id of ["auto", "fake"]) {
            const toggle = root.getElementById(id);
            if (!toggle) {
                continue;
            }
            toggle.setAttribute("role", "switch");
            toggle.setAttribute("tabindex", "0");
            toggle.setAttribute("aria-label", id === "auto"
                ? "Bật hoặc tắt Auto" : "Bật hoặc tắt Fake Time");
            toggle.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggle.click();
                }
            });
        }

        const targetInputCard = root.getElementById("minutes")?.closest(".card");
        if (targetInputCard) {
            targetInputCard.insertAdjacentHTML("beforeend", `
                <div class="ui-clock-helper">
                  Đồng hồ tính từ lúc Auto nhận được câu đầu tiên; tải lại cùng tab
                  hoặc tắt Auto không làm mất thời gian đã trôi qua.
                </div>
                <div class="ui-time-reset">
                  <button type="button" class="ui-small-btn" id="olm-time-new-attempt">
                    Bắt đầu lượt làm mới
                  </button>
                </div>
            `);
            root.getElementById("olm-time-new-attempt")?.addEventListener(
                "click", () => {
                    resetFakeExamTimer("người dùng bắt đầu lượt mới");
                    lastProcessedKey = null;
                    menuToast("Đồng hồ mới sẽ bắt đầu ở câu tiếp theo");
                }
            );
        }
        const statusBox = root.querySelector(".status-box");
        if (statusBox) {
            statusBox.insertAdjacentHTML("beforeend", `
                <div class="status-row ui-context-row ui-time-row">
                  <b class="ui-context-key">Đã trôi qua</b>
                  <span class="ui-context-value" id="olm-fake-elapsed">Chưa bắt đầu</span>
                </div>
                <div class="status-row ui-context-row ui-time-row">
                  <b class="ui-context-key">Giờ mục tiêu</b>
                  <span class="ui-context-value" id="olm-fake-deadline">Khi gặp câu đầu tiên</span>
                </div>
                <div class="status-row ui-context-row ui-time-row">
                  <b class="ui-context-key">Lịch chờ</b>
                  <span class="ui-context-value" id="olm-fake-waiting">OFF</span>
                </div>
            `);
            statusBox.insertAdjacentHTML("beforeend", `
                <div class="status-row ui-context-row">
                  <b class="ui-context-key">Dạng hiện tại</b>
                  <span class="ui-context-value" id="olm-current-type">Đang xác định</span>
                </div>
                <div class="status-row ui-context-row">
                  <b class="ui-context-key">Câu đang làm</b>
                  <span class="ui-context-value" id="olm-current-question">Chưa xác định</span>
                </div>
                <div class="status-row ui-context-row">
                  <b class="ui-context-key">Lần xử lý cuối</b>
                  <span class="ui-context-value" id="olm-last-result">Chưa thực hiện lượt nào</span>
                </div>
            `);
            const containingCard = statusBox.closest(".card");
            if (containingCard) {
                containingCard.insertAdjacentHTML("afterend", `
                  <div class="card" id="olm-metrics-card">
                    <div class="title">Thống kê 8 dạng bài</div>
                    <div class="desc">Thống kê các lượt handler đã thực thi.</div>
                    <div class="ui-metric-heading" aria-hidden="true">
                      <span>Dạng bài</span>
                      <span>Chạy</span>
                      <span>Xong</span>
                      <span>Lỗi</span>
                    </div>
                    <div id="olm-metrics-rows"></div>
                    <div class="ui-small-summary" id="olm-metrics-summary"></div>
                    <p class="ui-small-help">
                      “Xong” là handler báo đã xử lý; không phải kết quả OLM chấm đúng.
                      Các lượt thử bị từ chối trước khi vào handler không tính.
                    </p>
                    <div class="ui-metric-tools">
                      <button type="button" class="ui-small-btn" id="olm-metrics-reset">
                        Đặt lại thống kê
                      </button>
                      <button type="button" class="ui-small-btn" id="olm-position-reset">
                        Đặt lại vị trí menu
                      </button>
                    </div>
                  </div>
                `);
            }
        }

        const metricRows = root.getElementById("olm-metrics-rows");
        if (metricRows) {
            for (const handler of HANDLERS) {
                const row = document.createElement("div");
                row.className = "ui-metric-item";
                row.id = "olm-metric-" + handler.type;
                row.setAttribute("aria-label", OLM_MENU_TYPE_NAMES[handler.type]);
                const label = document.createElement("span");
                label.className = "ui-metric-label";
                label.textContent = OLM_MENU_TYPE_NAMES[handler.type];
                row.appendChild(label);
                for (const field of ["attempts", "processed", "failed"]) {
                    const span = document.createElement("span");
                    span.className = "ui-metric-number";
                    span.dataset.metric = field;
                    span.textContent = "0";
                    row.appendChild(span);
                }
                metricRows.appendChild(row);
            }
        }
        root.getElementById("olm-metrics-reset")?.addEventListener(
            "click", () => {
                resetOLMMenuMetrics();
                menuToast("Thống kê lượt chạy đã được đặt lại");
            }
        );
        root.getElementById("olm-position-reset")?.addEventListener(
            "click", () => {
                OLM_MENU_LAYOUT.x = null;
                OLM_MENU_LAYOUT.y = null;
                OLM_MENU_LAYOUT.launcherX = null;
                OLM_MENU_LAYOUT.launcherY = null;
                syncOLMMenuMode();
                menuToast("Đã đưa menu về vị trí mặc định");
            }
        );

        const menu = root.getElementById("menu");
        const launcher = root.getElementById("launcher");
        installOLMMenuDrag(root.querySelector(".menu .topbar"), menu, "menu");
        installOLMMenuDrag(launcher, launcher, "launcher");
        syncOLMMenuMode(false);
        renderOLMMenuMetrics(root);
        root.querySelector(".menu .body")?.insertAdjacentHTML(
            "beforeend",
            `<p class="ui-drag-hint">Kéo phần đầu menu để đổi vị trí. ` +
            `Các thay đổi giao diện được nhớ khi tải lại trang.</p>`
        );
        window.addEventListener("resize", () => syncOLMMenuMode(false));
    }

    // =============================================================
    // V1.5.8 - REFERENCE DESIGN, LIVE CONTROLS, NO UI AUTO-POPUP
    // =============================================================
    // The reference header is embedded once in the script, avoiding
    // remote image fetches and preserving the owner's exact artwork.
    // Only the illustrated header is raster; all toggles, inputs,
    // buttons, counters and dialogs remain native DOM controls.
    const OLM_ROYAL_HEADER_IMAGE = "data:image/webp;base64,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";
    const OLM_ROYAL_GOLD_STYLE = String.raw`/* ===============================================================
   OLM v1.5.8 - REFERENCE ROYAL GOLD MOBILE INTERFACE
   Header art is supplied by the user, while all controls remain
   actual accessible DOM elements wired to the original handlers.
   =============================================================== */
:host {
    color-scheme: dark !important;
    --royal-gold: #ffd571;
    --royal-gold-soft: #f4d594;
    --royal-ink: #100e0b;
    --royal-text: #fffaf1;
    --royal-secondary: #e5dccc;
    --royal-edge: #b98a38;
}
.menu:not(.minimized) {
    width: min(436px, calc(100vw - 8px)) !important;
    max-height: min(94dvh, 850px) !important;
    min-height: 0 !important;
    overflow-y: auto !important;
    overflow-x: hidden !important;
    border: 1px solid #a3772f !important;
    border-radius: 18px !important;
    background: linear-gradient(145deg, #1e160d, #080807 37%, #0a0907) !important;
    box-shadow: 0 16px 56px #000c, 0 0 32px #ffbe4533, inset 0 0 10px #ffe59a18 !important;
    scrollbar-width: none !important;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    isolation: isolate;
    color: var(--royal-text) !important;
}
.menu:not(.minimized)::-webkit-scrollbar { display: none !important; }
.menu:not(.minimized) .hero {
    height: auto !important;
    min-height: 0 !important;
    aspect-ratio: 691 / 376;
    border: none !important;
    background-size: 100% 100% !important;
    background-repeat: no-repeat !important;
    background-position: center !important;
    box-shadow: none !important;
}
.menu:not(.minimized) .hero::after { display: none !important; }
.menu:not(.minimized) .hero .identity,
.menu:not(.minimized) .hero .brand,
.menu:not(.minimized) .hero .hero-art { display: none !important; }
.menu:not(.minimized) .hero .topbar {
    top: 0 !important;
    left: 0 !important;
    right: 0 !important;
    width: 100% !important;
    height: 100% !important;
    position: absolute !important;
    z-index: 6;
    cursor: grab;
    touch-action: none;
}
.menu:not(.minimized) .hero .topbar:active { cursor: grabbing; }
.menu:not(.minimized) .window-actions {
    position: absolute;
    top: 2.7%;
    right: 1.7%;
    display: flex;
    gap: clamp(5px, 1.6vw, 11px);
    pointer-events: auto;
}
.menu:not(.minimized) .window-actions .win-btn {
    width: clamp(27px, 7.4vw, 44px) !important;
    height: clamp(27px, 7.4vw, 44px) !important;
    padding: 0;
    border: 0 !important;
    background: transparent !important;
    color: transparent !important;
    box-shadow: none !important;
    opacity: 0;
    pointer-events: auto;
}
.menu:not(.minimized) .window-actions .win-btn:focus-visible {
    opacity: 1;
    outline: 2px solid #ffeaac;
    outline-offset: 1px;
    border-radius: 50%;
    background: #1119 !important;
    color: #ffffff !important;
}
.menu .olm-hero-menu {
    position: absolute;
    z-index: 8;
    top: 16.4%;
    left: 13.9%;
    width: 6.7%;
    height: 14.7%;
    min-width: 25px;
    min-height: 25px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    cursor: pointer;
    color: transparent;
    touch-action: manipulation;
}
.menu .olm-hero-menu:focus-visible { outline: 2px solid #fff1af; }
.menu.minimized .olm-hero-menu { display: none !important; }
.menu:not(.minimized) .body {
    position: relative;
    margin-top: -1px;
    padding: 0 9px 12px !important;
    display: flex !important;
    flex-direction: column;
    gap: 8px !important;
    background: radial-gradient(circle at 94% 90%, #68400c24, transparent 44%),
                linear-gradient(180deg, #100e0b 0%, #090908 100%);
}
.menu:not(.minimized) .body > .card {
    position: relative;
    flex: none;
    padding: 12px 12px !important;
    border: 1.25px solid transparent !important;
    border-radius: 19px !important;
    background: linear-gradient(118deg, #29241d 0%, #11110f 51%, #262019 100%) padding-box,
                linear-gradient(125deg, #d9ab55 0%, #846331 44%, #e8c77a 82%, #9d7035 100%) border-box !important;
    box-shadow: 0 3px 0 #0009, 0 0 16px #efa93536,
                inset 0 1px 0 #ffedb527, inset 0 -9px 21px #0006 !important;
    overflow: hidden;
}
.menu:not(.minimized) .body > .card::before {
    content: "";
    position: absolute;
    z-index: 0;
    inset: 0;
    pointer-events: none;
    background: radial-gradient(circle at 13% -30%, #ffdc7430, transparent 40%),
                radial-gradient(circle at 100% 130%, #f5b63a1b, transparent 48%);
}
.menu:not(.minimized) .body > .card > * { position: relative; z-index: 1; }
.menu:not(.minimized) .body > .card:nth-child(1)::after {
    content: "✦";
    position: absolute;
    right: 25%;
    top: 12%;
    color: #ffd46c;
    font-size: 19px;
    text-shadow: 0 0 13px #ffb832;
    pointer-events: none;
}
.menu:not(.minimized) .row { gap: 11px !important; min-height: 47px; }
.menu:not(.minimized) .icon {
    display: grid;
    place-items: center;
    width: 51px !important;
    height: 51px !important;
    flex: 0 0 51px !important;
    border-radius: 15px !important;
    background: linear-gradient(145deg, #2e2415, #0b0a09 68%) !important;
    border: 1.4px solid #c99c54 !important;
    color: #ffd45e !important;
    box-shadow: inset 0 0 10px #cba04b30, 0 0 13px #ffc54555 !important;
}
.menu:not(.minimized) .icon svg {
    width: 27px !important;
    height: 27px !important;
    stroke-width: 2.2 !important;
    filter: drop-shadow(0 0 4px #ffc54a90);
}
.menu:not(.minimized) .title {
    color: #fffaf2 !important;
    font-size: 16px !important;
    line-height: 1.19 !important;
    letter-spacing: -.15px;
    font-weight: 800 !important;
    text-shadow: 0 1px 3px #000;
}
.menu:not(.minimized) .desc {
    margin-top: 6px;
    color: #e7e2d9 !important;
    font-size: 12px !important;
    line-height: 1.35 !important;
    font-weight: 400;
}
.menu:not(.minimized) .copy { padding-right: 1px; }
.menu:not(.minimized) .switch {
    width: 65px !important;
    flex: 0 0 65px !important;
    height: 35px !important;
    border-radius: 999px;
    border: 1.5px solid #9c8d78 !important;
    background: linear-gradient(120deg, #49433b, #272625) !important;
    box-shadow: inset 0 2px 9px #0008 !important;
    touch-action: manipulation;
}
.menu:not(.minimized) .switch i {
    width: 28px !important;
    height: 28px !important;
    top: 2px !important;
    left: 3px !important;
    background: #fefefe !important;
    box-shadow: 0 2px 6px #0007, inset 0 -2px 3px #ddd !important;
}
.menu:not(.minimized) .switch.on {
    background: linear-gradient(135deg, #ff9d10, #ffdc53 96%) !important;
    border-color: #ffe08c !important;
    box-shadow: 0 0 9px #ffd24d90, inset 0 0 8px #ffd85d6a !important;
}
.menu:not(.minimized) .switch.on i { left: 32px !important; }
.menu:not(.minimized) .switch:focus-visible { outline: 3px solid #fff1b9; outline-offset: 3px; }
.menu:not(.minimized) .field {
    margin-top: 8px !important;
    height: 48px !important;
    border: 1.5px solid #e4ad50 !important;
    border-radius: 11px !important;
    background: linear-gradient(90deg, #101011, #191817) !important;
    box-shadow: inset 0 0 11px #0008 !important;
}
.menu:not(.minimized) .field input {
    font-size: 18px !important;
    font-weight: 700;
    color: #fff !important;
    padding-left: 12px !important;
    opacity: 1;
}
.menu:not(.minimized) .field .unit {
    padding: 8px 12px;
    border-left: 1px solid #67573e;
    color: #eee4d4 !important;
    font-size: 13px !important;
}
.menu:not(.minimized) .note {
    margin-top: 8px !important;
    padding: 7px 9px !important;
    border: 1px solid #65543b !important;
    border-radius: 10px;
    background: linear-gradient(100deg, #252119, #131210) !important;
    color: #e2dace !important;
    font-size: 11px !important;
    line-height: 1.35;
}
.menu:not(.minimized) .note svg { color: #ffd260 !important; }
.menu:not(.minimized) .ui-clock-helper,
.menu:not(.minimized) .ui-time-reset { display: none !important; }
.menu:not(.minimized) .status-box {
    border: 1px solid #5a4629 !important;
    border-radius: 13px !important;
    margin-top: 9px !important;
    padding: 1px 11px !important;
    background: linear-gradient(115deg, #151513, #0c0c0b) !important;
    box-shadow: inset 0 0 10px #0007 !important;
}
.menu:not(.minimized) .status-row {
    min-height: 31px !important;
    gap: 9px;
    font-size: 12px !important;
    color: #f1eae0 !important;
}
.menu:not(.minimized) .status-row b {
    font-weight: 700;
    color: #f7eee0;
}
.menu:not(.minimized) .status-row.support {
    padding: 9px 0 !important;
    flex-direction: row !important;
    gap: 9px;
    align-items: flex-start !important;
}
.menu:not(.minimized) .olm-support-snapshot {
    flex: 1;
    color: #ddd6cd;
    font-size: 11px;
    line-height: 1.4;
    overflow-wrap: anywhere;
}
.menu:not(.minimized) .status-box .dot {
    width: 9px;
    height: 9px;
    box-shadow: 0 0 10px #32ff59;
}
.menu:not(.minimized) .pill {
    margin-left: 8px;
    padding: 4px 9px !important;
    border: 1px solid #41dd41 !important;
    border-radius: 99px;
    background: #103719 !important;
    color: #f4fff4 !important;
    font-size: 11px !important;
    box-shadow: 0 0 8px #41ce4b7d;
}
.menu:not(.minimized) .pill.off {
    background: #3a1616 !important;
    border-color: #f17272 !important;
    color: #ffd0d0 !important;
    box-shadow: none;
}
.menu:not(.minimized) .actions {
    display: grid !important;
    grid-template-columns: 1fr 1fr !important;
    gap: 8px !important;
    margin-top: 1px;
}
.menu:not(.minimized) .btn {
    min-width: 0;
    height: 51px !important;
    padding: 0 8px !important;
    border-radius: 14px !important;
    font-size: 14px !important;
    font-weight: 900 !important;
    cursor: pointer;
    transition: filter .15s, transform .15s;
}
.menu:not(.minimized) .btn.save {
    color: #fff8e8 !important;
    background: linear-gradient(110deg, #29241c, #0f0f0e 65%, #252017) !important;
    border: 1.5px solid #ffce68 !important;
    box-shadow: inset 0 0 12px #f5ba422f, 0 0 12px #ffc04a54 !important;
}
.menu:not(.minimized) .btn.run {
    color: #1e1409 !important;
    background: linear-gradient(145deg, #fff5a6 0%, #ffd44f 42%, #ffab16 100%) !important;
    border: 1.5px solid #fff0b2 !important;
    box-shadow: inset 0 2px 4px #ffedaf, 0 0 17px #ffd144a0 !important;
}
.menu:not(.minimized) .btn:active { transform: scale(.985); filter: brightness(.9); }
.menu:not(.minimized) .btn svg { width: 22px; height: 22px; }
.menu:not(.minimized) .olm-more {
    background: linear-gradient(115deg, #221a10, #0b0b0a 70%);
    border: 1px solid #916a31;
    border-radius: 13px;
    overflow: hidden;
    margin-top: 1px;
    box-shadow: inset 0 0 10px #facb2830;
}
.menu:not(.minimized) .olm-more summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 38px;
    padding: 10px 13px;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: .1px;
    color: #ffe6a2;
    list-style: none;
    touch-action: manipulation;
}
.menu:not(.minimized) .olm-more summary::-webkit-details-marker { display: none; }
.menu:not(.minimized) .olm-more summary::after { content: "⌄"; font-size: 18px; }
.menu:not(.minimized) .olm-more[open] summary::after { content: "⌃"; }
.menu:not(.minimized) .olm-more-content { padding: 0 10px 11px; }
.menu:not(.minimized) .olm-extra-clock {
    border: 1px solid #74562c;
    background: #10100f;
    border-radius: 10px;
    padding: 3px 9px;
    margin-bottom: 9px;
}
.menu:not(.minimized) .olm-extra-clock .status-row { padding: 6px 0 !important; }
.menu:not(.minimized) .olm-extra-clock .ui-context-value {
    color: #ffe3ac;
    max-width: 58%;
    white-space: normal;
}
.menu:not(.minimized) .olm-extra-clock .chips {
    display: flex;
    flex-wrap: wrap;
}
.menu:not(.minimized) .olm-more .ui-time-reset,
.menu:not(.minimized) .olm-more .ui-clock-helper { display: block !important; }
.menu:not(.minimized) .olm-more .ui-clock-helper { margin: 10px 0; color: #d9cdb2; }
.menu:not(.minimized) #olm-metrics-card {
    padding: 12px;
    border: 1px solid #90703f;
    border-radius: 11px;
    background: #151311;
    box-shadow: inset 0 0 14px #0006;
}
.menu:not(.minimized) #olm-metrics-card .title { font-size: 15px !important; }
.menu:not(.minimized) .olm-more .admin-footer { margin-top: 10px; }
.menu:not(.minimized) .olm-more .ui-drag-hint { color: #d5c7ab; font-size: 11px; }
.menu:not(.minimized) .ui-small-btn {
    border: 1px solid #c29952;
    color: #ffe6b4;
    background: #2b2115;
    border-radius: 9px;
    padding: 8px 12px;
}
.menu.minimized {
    background: linear-gradient(120deg, #2b1e0d, #0d0c0b 66%) !important;
    border-color: #c2944e !important;
    box-shadow: 0 0 15px #ffc24e68, 0 8px 24px #000b !important;
}
.menu.minimized .brand-main,
.menu.minimized .brand-sub { color: #fff0b6 !important; }
.launcher {
    border-color: #ffd47a !important;
    box-shadow: 0 0 0 3px #2f1e0e, 0 0 22px #ffa91d9a, 0 9px 22px #000c !important;
}
.toast {
    color: #fff6df !important;
    font-size: 12px;
    max-width: min(92vw, 360px);
    text-align: center;
}
@media (max-width: 560px) {
    .menu:not(.minimized) {
        width: calc(100vw - 8px) !important;
        max-height: min(94dvh, 850px) !important;
        border-radius: 15px !important;
    }
    .menu:not(.minimized) .title { font-size: 14.5px !important; }
    .menu:not(.minimized) .desc { font-size: 11.2px !important; }
    .menu:not(.minimized) .body { padding: 0 7px 9px !important; gap: 7px !important; }
    .menu:not(.minimized) .body > .card { padding: 10px 10px !important; border-radius: 17px !important; }
    .menu:not(.minimized) .icon { width: 45px !important; height: 45px !important; flex-basis: 45px !important; }
    .menu:not(.minimized) .icon svg { width: 25px !important; height: 25px !important; }
    .menu:not(.minimized) .row { gap: 9px !important; }
    .menu:not(.minimized) .switch { width: 61px !important; flex-basis: 61px !important; }
    .menu:not(.minimized) .switch.on i { left: 28px !important; }
    .menu:not(.minimized) .btn { height: 46px !important; font-size: 13px !important; }
    .menu:not(.minimized) .field { height: 43px !important; }
    .menu:not(.minimized) .field input { font-size: 17px !important; }
    .menu:not(.minimized) .note { font-size: 10px !important; }
}
@media (max-width: 355px) {
    .menu:not(.minimized) .body > .card { padding: 9px !important; }
    .menu:not(.minimized) .icon { width: 41px !important; height: 41px !important; flex-basis: 41px !important; }
    .menu:not(.minimized) .title { font-size: 13.3px !important; }
    .menu:not(.minimized) .desc { font-size: 10.7px !important; }
    .menu:not(.minimized) .switch { width: 56px !important; flex-basis: 56px !important; }
    .menu:not(.minimized) .switch.on i { left: 23px !important; }
}
@media (prefers-reduced-motion: reduce) {
    .menu *, .menu *::before, .menu *::after { transition: none !important; }
}
/* Compact bar uses its original live label, never the large art crop. */
.menu.minimized .hero { background-image: none !important; }
/* Size must settle before the saved drag position is clamped. */
.menu { transition: none !important; }
/* Even with Fake Time OFF, the chosen minutes must remain readable. */
.menu:not(.minimized) .field.disabled {
    opacity: .91 !important;
    filter: none !important;
}
.menu:not(.minimized) .field.disabled input { color: #f6e8cb !important; }`;

    function installOLMReferenceGoldUI(root) {
        const menu = root.getElementById("menu");
        const body = menu?.querySelector(".body");
        const hero = menu?.querySelector(".hero");
        if (!menu || !body || !hero) {
            warn("ROYAL UI: menu chưa sẵn sàng, giữ nguyên giao diện gốc");
            return false;
        }

        // Append after the legacy UI styles: overrides presentation only.
        // The original click listeners are registered against existing IDs.
        const style = document.createElement("style");
        style.id = "olm-v158-reference-gold-style";
        style.textContent = OLM_ROYAL_GOLD_STYLE;
        root.appendChild(style);

        // The source artwork contains the title, mascot and illustrated
        // top buttons. Transparent, focusable hit targets sit above them.
        hero.style.backgroundImage = `url("${OLM_ROYAL_HEADER_IMAGE}")`;
        hero.setAttribute("aria-label", "OLM Auto Menu, giao diện vàng kim");
        root.getElementById("minimize")?.setAttribute("aria-label", "Thu gọn menu");
        root.getElementById("close")?.setAttribute("aria-label", "Đóng menu");

        // Reuse the drawn menu-bars icon as an additional access point
        // for the detail section, without making it part of the picture.
        const headerMore = document.createElement("button");
        headerMore.type = "button";
        headerMore.className = "olm-hero-menu";
        headerMore.id = "olm-royal-head-more";
        headerMore.textContent = "Thông tin";
        headerMore.setAttribute("aria-label", "Mở thêm thông tin và thống kê");
        headerMore.title = "Xem thông tin và thống kê";
        hero.appendChild(headerMore);

        // Replace only decorative SVGs; the outer .icon card and
        // its functional switches keep their identity and listeners.
        const cards = [...body.children].filter(el => el.classList.contains("card"));
        const icons = [
            '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.05.05-1.87 1.87-.05-.05A1.7 1.7 0 0 0 16 18.4a1.7 1.7 0 0 0-1.5 1.67V20h-5v-.08A1.7 1.7 0 0 0 8 18.4a1.7 1.7 0 0 0-1.87.34l-.05.05-1.87-1.87.05-.05A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.67-1.5H3v-3h.08A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.05-.05 1.87-1.87.05.05A1.7 1.7 0 0 0 8 5.6a1.7 1.7 0 0 0 1.5-1.67V4h5v.08A1.7 1.7 0 0 0 16 5.6a1.7 1.7 0 0 0 1.87-.34l.05-.05 1.87 1.87-.05.05A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.67 1.5H21v3h-.08A1.7 1.7 0 0 0 19.4 15Z"/>',
            '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
            '<circle cx="12" cy="13" r="8"/><path d="M12 8v5l3 2M9 2h6M12 2v3"/><circle cx="18.5" cy="20" r="2.1"/>',
            '<path d="M2 12h4l3-7 5 14 3-7h5"/>'
        ];
        cards.slice(0, 4).forEach((card, index) => {
            const icon = card.querySelector(".icon");
            if (icon) {
                icon.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[index]}</svg>`;
            }
        });

        const fakeCard = root.getElementById("fake")?.closest(".card");
        if (fakeCard) {
            const title = fakeCard.querySelector(".title");
            const desc = fakeCard.querySelector(".desc");
            if (title) title.textContent = "Fake thời gian làm bài";
            if (desc) desc.textContent = "Auto chờ theo đồng hồ thật để đạt số phút đã đặt.";
        }
        const note = root.querySelector(".field")?.closest(".card")?.querySelector(".note span");
        if (note) {
            note.textContent = "Tắt Fake Time thì Auto trở về tốc độ mặc định.";
        }
        const run = root.getElementById("run");
        if (run) {
            run.setAttribute("title", "Xử lý câu hiện tại; vẫn chờ đủ giờ nếu Fake Time bật");
            run.lastChild.textContent = " Chạy ngay";
        }

        // Keep the first four reference cards visible. Advanced status,
        // historical counters, drag position and the reset-time action
        // are moved into an accessible expander, NOT discarded.
        const more = document.createElement("details");
        more.className = "olm-more";
        more.id = "olm-royal-more";
        more.innerHTML = `
            <summary>✦ Thông tin nâng cao & thống kê 8 dạng</summary>
            <div class="olm-more-content"></div>
        `;
        const extraContent = more.querySelector(".olm-more-content");
        const extraClock = document.createElement("div");
        extraClock.className = "olm-extra-clock";
        const statusBox = root.querySelector(".status-box");
        if (statusBox) {
            const allRows = [...statusBox.children];
            const statusRow = allRows.find(row => row.querySelector("#status"));
            const supportRow = allRows.find(row => row.classList.contains("support"));
            const chips = supportRow?.querySelector(".chips");
            for (const row of allRows) {
                if (row !== statusRow && row !== supportRow) {
                    extraClock.appendChild(row);
                }
            }
            if (supportRow) {
                const snapshot = document.createElement("div");
                snapshot.className = "olm-support-snapshot";
                snapshot.textContent = "Trắc nghiệm / Đúng Sai / Điền đáp án / Nối cặp / Phân loại / +3 dạng";
                supportRow.appendChild(snapshot);
                if (chips) {
                    const chipsWrapper = document.createElement("div");
                    chipsWrapper.className = "status-row support";
                    const label = document.createElement("b");
                    label.textContent = "Đủ 8 dạng:";
                    chipsWrapper.appendChild(label);
                    chipsWrapper.appendChild(chips);
                    extraClock.appendChild(chipsWrapper);
                }
            }
        }
        extraContent.appendChild(extraClock);
        const helper = root.querySelector(".ui-clock-helper");
        const reset = root.getElementById("olm-time-new-attempt")?.closest(".ui-time-reset");
        if (helper) extraContent.appendChild(helper);
        if (reset) extraContent.appendChild(reset);
        const metrics = root.getElementById("olm-metrics-card");
        if (metrics) extraContent.appendChild(metrics);
        const footer = body.querySelector(".admin-footer");
        if (footer) extraContent.appendChild(footer);
        const dragHint = body.querySelector(".ui-drag-hint");
        if (dragHint) extraContent.appendChild(dragHint);
        body.appendChild(more);

        headerMore.addEventListener("click", event => {
            event.stopPropagation();
            more.open = !more.open;
            headerMore.setAttribute("aria-expanded", String(more.open));
            if (more.open) {
                more.scrollIntoView({block: "nearest", behavior: "smooth"});
            }
        });
        headerMore.setAttribute("aria-controls", more.id);
        headerMore.setAttribute("aria-expanded", "false");
        more.addEventListener("toggle", () => {
            headerMore.setAttribute("aria-expanded", String(more.open));
        });

        // On the first Royal Gold install, pressing the small avatar should
        // open the full illustrated panel. Keep later user mini/full choices.
        try {
            const migrationKey = "olm-auto-royal-first-open-v158";
            if (localStorage.getItem(migrationKey) !== "1") {
                OLM_MENU_LAYOUT.beforeHiddenMode = "full";
                saveOLMMenuLayout();
                localStorage.setItem(migrationKey, "1");
            }
        } catch (error) {
            warn("ROYAL UI: không lưu được kiểu mở lần đầu", error);
        }

        // Restore hidden-on-refresh behavior from 1.5.6/1.5.8.
        // A UI redesign must never turn the main panel into a popup.
        syncOLMMenuMode(false);
        return true;
    }

    function createOLMAutoMenu() {
        if (
            !CONFIG.uiEnabled ||
            document.getElementById(
                "olm-auto-menu-v150-host"
            )
        ) {
            return;
        }

        if (
            !document.documentElement
        ) {
            setTimeout(
                createOLMAutoMenu,
                60
            );

            return;
        }

        const host =
            document.createElement(
                "div"
            );

        host.id =
            "olm-auto-menu-v150-host";

        host.style.cssText =
            "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";

        const root =
            host.attachShadow({
                mode:
                    "open"
            });

        root.innerHTML =
            "<style>\n*{box-sizing:border-box}\n:host{\n  --bg:#070604; --panel:#15110b; --panel2:#21180c;\n  --gold:#ffc53d; --gold2:#ff9d11; --gold3:#ffe98e;\n  --line:#8b6426; --muted:#bdb6aa; --green:#57ec67;\n  --shadow:0 18px 50px #000a;\n  --pad:16px;      /* lề chung: topbar, logo, thẻ cùng một đường thẳng */\n  --gap:12px;      /* khoảng cách chung giữa các thẻ */\n  --icon:52px;     /* kích thước icon thống nhất cho mọi thẻ */\n}\nhtml,body{margin:0;background:#000;color:#fff;font-family:Inter,system-ui,-apple-system,\"Segoe UI\",Roboto,Arial,sans-serif;-webkit-font-smoothing:antialiased}\nbody{min-height:100vh;display:grid;place-items:start center;padding:24px 14px;background:\nradial-gradient(circle at 50% -10%,#4a2d0e 0,transparent 32%),\nlinear-gradient(#090805,#020202 70%)}\nbutton,input{font:inherit}\nbutton:focus-visible{outline:2px solid var(--gold3);outline-offset:2px}\n.field:focus-within{border-color:var(--gold3);box-shadow:0 0 0 3px #ffc53d33}\nsvg.i{width:1em;height:1em;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;display:block;flex:none}\n\n.menu{\n  width:min(690px,100%);\n  overflow:hidden;\n  position:relative;\n  border-radius:26px;\n  border:1px solid #6b4d1c;\n  background:linear-gradient(180deg,#1a140b 0,#0d0b07 38%,#070604 100%);\n  box-shadow:0 0 0 1px #1e160a,var(--shadow),0 0 45px #ffb11d1f;\n  transform-origin:top center;\n  transition:.28s ease;\n}\n.menu.minimized .body{display:none}\n.menu.minimized .hero{height:92px;border-bottom:0}\n.menu.minimized .brand{bottom:50%;transform:translateY(50%);left:calc(var(--pad) + 62px + 12px);max-width:none}\n.menu.minimized .brand-main{font-size:30px;letter-spacing:-1.5px}\n.menu.minimized .brand-sub{font-size:14px;margin-top:6px;letter-spacing:-.5px}\n.menu.minimized .badge,.menu.minimized .hero-art,.menu.minimized .admin-chip{display:none}\n.menu.hidden{display:none}\n\n/* ───────── HERO ───────── */\n.hero{\n  position:relative;\n  height:300px;\n  overflow:hidden;\n  border-bottom:1px solid #694b1b;\n  background:\n    radial-gradient(circle at 76% 50%,#ffb11925 0,transparent 29%),\n    linear-gradient(135deg,#2c1f0f 0%,#120e08 52%,#080705 100%);\n  transition:.28s ease;\n}\n.hero:after{\n  content:\"\";\n  position:absolute;inset:0;\n  pointer-events:none;\n  background:\n  linear-gradient(105deg,transparent 27%,#ffe2770a 45%,transparent 61%),\n  radial-gradient(circle at 15% 12%,#fbc74e13 0,transparent 22%);\n}\n\n.topbar{\n  position:absolute;left:var(--pad);right:var(--pad);top:var(--pad);\n  z-index:5;display:flex;align-items:center;justify-content:space-between;gap:12px;\n}\n.identity{display:flex;align-items:center;gap:12px;min-width:0}\n.avatar{\n  width:62px;height:62px;border-radius:50%;overflow:hidden;flex:0 0 62px;\n  border:2px solid #ffd45d;background:#100c06;\n  box-shadow:0 0 0 4px #2a1d0c,0 0 22px #ffb21e66;\n}\n.avatar img{width:100%;height:100%;object-fit:cover;object-position:center 30%;display:block}\n.admin-chip{\n  min-width:0;\n  border:1px solid #76531e;border-radius:14px;\n  padding:8px 12px;background:#110e09c9;backdrop-filter:blur(8px);\n  box-shadow:inset 0 0 20px #ffbb1910;\n}\n.admin-label{font-size:10px;letter-spacing:1.4px;color:#9f978a;font-weight:800;line-height:1.2}\n.admin-name{\n  margin-top:3px;font-size:14px;font-weight:800;white-space:nowrap;line-height:1.2;\n  background:linear-gradient(90deg,#fff3af,#ffba2d);\n  -webkit-background-clip:text;background-clip:text;color:transparent\n}\n.window-actions{display:flex;gap:10px}\n.win-btn{\n  width:44px;height:44px;border-radius:50%;cursor:pointer;padding:0;\n  display:grid;place-items:center;color:#ffe4a2;font-size:24px;line-height:1;\n  border:1px solid #8f6829;background:#15110dcc;\n  box-shadow:inset 0 0 13px #ffb00012,0 5px 18px #0005;\n  transition:.2s;\n}\n.win-btn:active{transform:scale(.92)}\n\n.brand{position:absolute;left:var(--pad);bottom:28px;z-index:3;max-width:50%;transition:.28s}\n.brand-main{\n  font-size:66px;line-height:.85;font-weight:900;letter-spacing:-4px;\n  background:linear-gradient(180deg,#fff4bc,#ffd64e 42%,#ff9c0c);\n  -webkit-background-clip:text;background-clip:text;color:transparent;\n  filter:drop-shadow(0 5px 10px #0008);\n  transition:.28s;\n}\n.brand-sub{margin-top:10px;font-size:29px;font-weight:900;line-height:1;letter-spacing:-1px;transition:.28s;white-space:nowrap}\n.badge{\n  margin-top:16px;width:max-content;max-width:100%;\n  display:flex;align-items:center;gap:7px;\n  border:1px solid #c48923;border-radius:999px;padding:8px 14px;\n  background:#151006dd;color:#ffda64;font-size:13px;font-weight:800;line-height:1;\n  box-shadow:inset 0 0 18px #ffb00014;\n}\n.badge svg{font-size:14px;fill:currentColor;stroke:none}\n\n/* ảnh nhân vật: lấp đầy nửa phải, mờ dần vào nền – không còn khung chữ nhật */\n.hero-art{\n  position:absolute;top:0;right:0;bottom:0;width:42%;z-index:1;overflow:hidden;\n  -webkit-mask-image:linear-gradient(to right,transparent 0,#000 42%);\n          mask-image:linear-gradient(to right,transparent 0,#000 42%);\n}\n.hero-img{\n  position:absolute;inset:0;width:100%;height:100%;display:block;\n  object-fit:cover;object-position:50% 0;\n  transform:scale(1.08);transform-origin:50% 100%;               /* cắt bỏ viền trắng của ảnh gốc */\n  filter:saturate(.92) brightness(.9) contrast(1.04);\n}\n\n/* ───────── BODY ───────── */\n.body{padding:var(--pad);display:flex;flex-direction:column;gap:var(--gap)}\n.card{\n  padding:16px;border-radius:18px;\n  border:1px solid #74511d;\n  background:\n   radial-gradient(circle at 100% 0,#ffc1260a,transparent 30%),\n   linear-gradient(135deg,#21190f,#15110b 60%,#0e0c08);\n  box-shadow:inset 0 0 24px #ffb00009,0 9px 22px #0005;\n}\n.row{display:flex;align-items:center;gap:14px}\n.icon{\n  flex:0 0 var(--icon);width:var(--icon);height:var(--icon);border-radius:14px;\n  display:grid;place-items:center;font-size:26px;color:#ffd44e;\n  border:1px solid #a97522;background:linear-gradient(145deg,#1e170d,#0d0b08);\n  box-shadow:inset 0 0 17px #ffb60016;\n}\n.copy{flex:1;min-width:0}\n.title{font-size:18px;font-weight:800;line-height:1.25}\n.desc{margin-top:4px;font-size:13.5px;color:var(--muted);line-height:1.45}\n.switch{\n  flex:0 0 72px;width:72px;height:40px;border-radius:999px;\n  position:relative;cursor:pointer;background:#37332b;border:1px solid #5c5548;\n  transition:.24s;box-shadow:inset 0 0 12px #0008;\n}\n.switch i{\n  position:absolute;width:30px;height:30px;border-radius:50%;top:4px;left:4px;\n  background:#f7f7f7;box-shadow:0 3px 9px #000a;transition:.24s;\n}\n.switch.on{background:linear-gradient(135deg,#ff9910,#ffd838);border-color:#ffd257;box-shadow:0 0 17px #ffb00050}\n.switch.on i{left:34px}\n\n/* phần mở rộng của thẻ: luôn chạy full-width, dưới hàng icon + tiêu đề */\n.field{\n  margin-top:14px;height:52px;border-radius:13px;overflow:hidden;\n  border:1px solid #bd8124;background:#0c0b08;display:flex;align-items:center;\n  transition:border-color .2s,box-shadow .2s;\n}\n.field input{flex:1;min-width:0;height:100%;border:0;outline:0;background:transparent;color:#fff;padding:0 16px;font-size:20px;font-weight:800}\n.unit{padding:0 16px;color:#ddd5ca;font-size:14px}\n.note{\n  margin-top:10px;padding:9px 12px;border-radius:10px;border:1px solid #4c422f;background:#15120e;\n  color:#a8a197;font-size:12.5px;line-height:1.4;display:flex;gap:8px;align-items:flex-start;\n}\n.note svg{font-size:15px;margin-top:1px;color:#c99a39}\n\n.status-box{margin-top:14px;border:1px solid #56451f;border-radius:13px;background:#0d0c09;padding:0 14px}\n.status-row{display:flex;align-items:center;gap:9px;min-height:48px;font-size:13.5px;color:#d8d3cb}\n.status-row b{font-weight:700;white-space:nowrap}\n.status-row + .status-row{border-top:1px dashed #373126}\n.status-row.support{flex-direction:column;align-items:flex-start;gap:9px;padding:12px 0}\n.dot{width:10px;height:10px;border-radius:50%;background:#55ed67;box-shadow:0 0 12px #4cff5d;flex:none}\n.pill{margin-left:auto;padding:4px 12px;border:1px solid #39c84c;border-radius:999px;background:#0d3514;color:#c0ffc8;font-weight:800;font-size:13px}\n.chips{display:flex;flex-wrap:wrap;gap:6px}\n.chip{padding:5px 10px;border-radius:999px;border:1px solid #5b4520;background:#17120a;color:#e6dcc8;font-size:12.5px;line-height:1.2}\n\n.admin-footer{\n  display:flex;align-items:center;justify-content:space-between;gap:10px;\n  padding:11px 14px;border-radius:15px;border:1px solid #4d3a18;\n  background:linear-gradient(90deg,#100d08,#181109);\n  color:#aca497;font-size:12.5px;\n}\n.admin-footer b{color:#ffd45e;font-size:13px}\n.version{padding:4px 9px;border-radius:999px;background:#221807;color:#c99a39;border:1px solid #60471e;font-size:12px;white-space:nowrap}\n\n.actions{display:grid;grid-template-columns:1fr 1.18fr;gap:var(--gap)}\n.btn{\n  height:60px;border-radius:16px;cursor:pointer;font-size:16.5px;font-weight:800;\n  display:flex;align-items:center;justify-content:center;gap:10px;\n}\n.btn svg{font-size:20px}\n.save{border:1px solid #95671f;background:linear-gradient(#201a12,#11100c);color:#fff}\n.run{border:1px solid #ffda5d;background:linear-gradient(135deg,#ffe86d,#ffc239 45%,#ff9b0d);color:#1a1107;box-shadow:0 0 22px #ffaf1b4f}\n.run svg{fill:currentColor;stroke:none}\n.btn:active{transform:scale(.98)}\n\n/* ───────── LAUNCHER / TOAST ───────── */\n.launcher{\n  position:fixed;right:18px;bottom:22px;z-index:100;\n  width:70px;height:70px;border-radius:50%;padding:4px;\n  border:1px solid #f3b739;background:#17110a;\n  box-shadow:0 0 0 4px #261a0b,0 8px 30px #000,0 0 22px #ffb31977;\n  cursor:pointer;display:none;\n}\n.launcher.show{display:block}\n.launcher img{width:100%;height:100%;object-fit:cover;border-radius:50%;object-position:center 30%;display:block}\n.launcher:after{\n  content:\"OLM\";position:absolute;right:52px;top:17px;\n  padding:6px 10px;border-radius:10px 0 0 10px;border:1px solid #79551e;border-right:0;\n  background:#16110a;color:#ffcf50;font-size:11px;font-weight:900;letter-spacing:.8px\n}\n\n.toast{\n  position:fixed;left:50%;bottom:28px;z-index:200;\n  transform:translate(-50%,18px);opacity:0;pointer-events:none;\n  padding:10px 15px;border-radius:12px;background:#17130e;border:1px solid #9b7027;\n  box-shadow:0 10px 30px #0009;transition:.22s;\n}\n.toast.show{opacity:1;transform:translate(-50%,0)}\n\n/* ───────── RESPONSIVE ───────── */\n@media(max-width:560px){\n :host{--pad:14px;--gap:11px;--icon:48px}\n body{padding:0}\n .menu{width:100%;min-height:100vh;min-height:100dvh;border-radius:0;border-left:0;border-right:0}\n .hero{height:276px}\n .hero-art{width:56%}\n .brand{bottom:24px;max-width:56%}\n .brand-main{font-size:54px;letter-spacing:-3px}\n .brand-sub{font-size:24px;margin-top:8px}\n .badge{font-size:12px;padding:7px 12px;margin-top:14px}\n .card{padding:14px;border-radius:16px}\n .row{gap:12px}\n .icon{font-size:24px;border-radius:13px}\n .title{font-size:16.5px}\n .desc{font-size:12.6px}\n .switch{flex-basis:64px;width:64px;height:36px}\n .switch i{width:26px;height:26px}\n .switch.on i{left:32px}\n .admin-chip{padding:7px 10px}\n .admin-name{font-size:12.5px}\n .admin-label{font-size:9px}\n .avatar{width:56px;height:56px;flex-basis:56px}\n .win-btn{width:40px;height:40px}\n .btn{height:56px;font-size:15.5px}\n .field{height:50px}\n .menu.minimized{min-height:0}\n .menu.minimized .hero{height:84px}\n .menu.minimized .brand{left:calc(var(--pad) + 56px + 12px)}\n .menu.minimized .brand-main{font-size:27px}\n .menu.minimized .brand-sub{font-size:13px}\n}\n@media(max-width:390px){\n :host{--pad:12px;--icon:44px}\n .hero{height:262px}\n .brand-main{font-size:48px}\n .brand-sub{font-size:21px}\n .admin-chip{display:none}\n .icon{font-size:22px}\n .title{font-size:15.5px}\n .desc{font-size:12px}\n .switch{flex-basis:58px;width:58px;height:34px}\n .switch i{width:24px;height:24px}\n .switch.on i{left:28px}\n .card{padding:13px}\n .chip{font-size:12px;padding:4px 9px}\n}\n@media(prefers-reduced-motion:reduce){*{transition:none!important}}\n\n\n/* ===== Userscript overlay adaptation ===== */\n:host{\n  all:initial;\n  --bg:#070604; --panel:#15110b; --panel2:#21180c;\n  --gold:#ffc53d; --gold2:#ff9d11; --gold3:#ffe98e;\n  --line:#8b6426; --muted:#bdb6aa; --green:#57ec67;\n  --shadow:0 18px 50px #000a;\n  --pad:16px; --gap:12px; --icon:52px;\n  font-family:Inter,system-ui,-apple-system,\"Segoe UI\",Roboto,Arial,sans-serif;\n}\n.menu{\n  position:fixed !important;\n  top:12px;\n  right:12px;\n  z-index:2147483646;\n  width:min(690px,calc(100vw - 24px));\n  max-height:calc(100dvh - 24px);\n  overflow:auto !important;\n  pointer-events:auto;\n  overscroll-behavior:contain;\n  scrollbar-width:none;\n}\n.menu::-webkit-scrollbar{display:none}\n.launcher{z-index:2147483647 !important;pointer-events:auto}\n.toast{z-index:2147483647 !important}\n.time-left{\n  margin-left:auto;\n  color:#ffd45e;\n  font-weight:850;\n  font-variant-numeric:tabular-nums;\n  letter-spacing:.4px;\n}\n.pill.off{border-color:#7e3a3a;background:#351010;color:#ffb0b0}\n.dot.off{background:#ff5d66;box-shadow:0 0 12px #ff3344}\n.field.disabled{opacity:.48;filter:saturate(.45)}\n@media(max-width:560px){\n  .menu{\n    top:0;\n    right:0;\n    width:100%;\n    max-height:100dvh;\n  }\n}\n</style>\n<div class=\"menu hidden\" id=\"menu\" aria-hidden=\"true\">\n  <section class=\"hero\">\n    <div class=\"topbar\">\n      <div class=\"identity\">\n        <div class=\"avatar\"><img src=\"\" data-olm-mascot alt=\"\"></div>\n        <div class=\"admin-chip\">\n          <div class=\"admin-label\">ADMIN / DEVELOPER</div>\n          <div class=\"admin-name\">TIỆP GÀ CUI</div>\n        </div>\n      </div>\n      <div class=\"window-actions\">\n        <button class=\"win-btn\" id=\"minimize\" title=\"Thu gọn\">−</button>\n        <button class=\"win-btn\" id=\"close\" title=\"Đóng menu\">×</button>\n      </div>\n    </div>\n\n    <div class=\"brand\">\n      <div class=\"brand-main\">OLM</div>\n      <div class=\"brand-sub\">AUTO MENU</div>\n      <div class=\"badge\">\n        <svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M13 2 4 14h7l-1 8 9-12h-7z\"/></svg>\n        Điều khiển nhanh\n      </div>\n    </div>\n\n    <div class=\"hero-art\"><img class=\"hero-img\" src=\"\" alt=\"\"></div>\n  </section>\n\n  <section class=\"body\">\n    <div class=\"card\">\n      <div class=\"row\">\n        <div class=\"icon\"><svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M12 3v8\"/><path d=\"M6.3 6.8a8 8 0 1 0 11.4 0\"/></svg></div>\n        <div class=\"copy\">\n          <div class=\"title\">Bật / Tắt Auto</div>\n          <div class=\"desc\">Bật để tự động làm bài trên OLM theo cấu hình đã chọn.</div>\n        </div>\n        <div class=\"switch on\" id=\"auto\"><i></i></div>\n      </div>\n    </div>\n\n    <div class=\"card\">\n      <div class=\"row\">\n        <div class=\"icon\"><svg class=\"i\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/></svg></div>\n        <div class=\"copy\">\n          <div class=\"title\">Thời gian thực (Fake Time)</div>\n          <div class=\"desc\">Auto chờ theo đồng hồ thật để đạt số phút đã đặt.</div>\n        </div>\n        <div class=\"switch on\" id=\"fake\"><i></i></div>\n      </div>\n    </div>\n\n    <div class=\"card\">\n      <div class=\"row\">\n        <div class=\"icon\"><svg class=\"i\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"13.5\" r=\"7.5\"/><path d=\"M12 9.5v4l2.5 1.5M9.5 3h5\"/></svg></div>\n        <div class=\"copy\">\n          <div class=\"title\">Thời gian mục tiêu (phút)</div>\n          <div class=\"desc\">Đặt tổng thời gian mong muốn cho toàn bộ bài.</div>\n        </div>\n      </div>\n      <div class=\"field\">\n        <input id=\"minutes\" type=\"number\" min=\"1\" max=\"999\" value=\"30\" inputmode=\"numeric\" aria-label=\"Thời gian mục tiêu (phút)\">\n        <span class=\"unit\">phút</span>\n      </div>\n      <div class=\"note\">\n        <svg class=\"i\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 11v5M12 8h.01\"/></svg>\n        <span>Khi tắt Fake Time, Auto trở về tốc độ mặc định. Nút Chạy ngay vẫn tôn trọng thời gian chờ nếu Fake đang bật.</span>\n      </div>\n    </div>\n\n    <div class=\"card\">\n      <div class=\"row\">\n        <div class=\"icon\"><svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M3 12h4l3-8 4 16 3-8h4\"/></svg></div>\n        <div class=\"copy\">\n          <div class=\"title\">Trạng thái &amp; Thông tin</div>\n        </div>\n      </div>\n      <div class=\"status-box\">\n        <div class=\"status-row\"><span class=\"dot\"></span><b>Trạng thái</b><span class=\"pill\" id=\"status\">Sẵn sàng</span></div>\n        <div class=\"status-row\"><b>Thời gian còn lại</b><span class=\"time-left\" id=\"timeRemaining\">OFF</span></div>\n        <div class=\"status-row support\">\n          <b>Đang hỗ trợ</b>\n          <div class=\"chips\">\n            <span class=\"chip\">Trắc nghiệm</span>\n            <span class=\"chip\">Đúng Sai</span>\n            <span class=\"chip\">Điền đáp án</span>\n            <span class=\"chip\">Nối cặp</span>\n            <span class=\"chip\">Phân loại</span>\n            <span class=\"chip\">Kéo thả</span>\n          </div>\n        </div>\n      </div>\n    </div>\n\n    <div class=\"admin-footer\">\n      <span>Designed &amp; managed by <b>TIỆP GÀ CUI</b></span>\n      <span class=\"version\">v1.5.8</span>\n    </div>\n\n    <div class=\"actions\">\n      <button class=\"btn save\" id=\"save\">\n        <svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M5 4h11l3 3v13H5z\"/><path d=\"M8 4v5h7V4M8 20v-6h8v6\"/></svg>\n        Lưu cài đặt\n      </button>\n      <button class=\"btn run\" id=\"run\">\n        <svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M7 4.5v15l12-7.5z\"/></svg>\n        Xử lý câu\n      </button>\n    </div>\n  </section>\n</div>\n\n<button class=\"launcher show\" id=\"launcher\" aria-expanded=\"false\" aria-controls=\"menu\" title=\"Mở OLM Auto Menu\">\n  <img src=\"\" data-olm-mascot alt=\"\">\n</button>\n\n<div class=\"toast\" id=\"toast\"></div>";

        // v1.5.6 keeps the Gold Luxury stylesheet and boots with the panel hidden.
        const uiStyle = document.createElement("style");
        uiStyle.id = "olm-ui-v156-overrides";
        uiStyle.textContent = OLM_MENU_V155_CSS;
        root.appendChild(uiStyle);

        root.querySelectorAll(
            "img[data-olm-mascot]"
        ).forEach(
            img => {
                img.src =
                    OLM_MENU_MASCOT;
            }
        );

        document.documentElement
            .appendChild(
                host
            );

        OLM_MENU_UI =
            host;

        const menu =
            root.getElementById(
                "menu"
            );

        const launcher =
            root.getElementById(
                "launcher"
            );

        const auto =
            root.getElementById(
                "auto"
            );

        const fake =
            root.getElementById(
                "fake"
            );

        const minutes =
            root.getElementById(
                "minutes"
            );

        const minimize =
            root.getElementById(
                "minimize"
            );

        const close =
            root.getElementById(
                "close"
            );

        const save =
            root.getElementById(
                "save"
            );

        const run =
            root.getElementById(
                "run"
            );

        if (
            minutes
        ) {
            minutes.value =
                String(
                    CONFIG.fakeTotalMinutes
                );
        }

        auto?.addEventListener(
            "click",
            () => {
                CONFIG.auto =
                    !CONFIG.auto;

                lastProcessedKey =
                    null;

                // Pause only the automatic worker. Real elapsed time
                // keeps running until the user's original deadline.
                saveMenuConfig();
                updateOLMMenuStatus();

                menuToast(
                    CONFIG.auto
                        ? "✓ Auto đã bật"
                        : "Auto đã tắt"
                );
            }
        );

        fake?.addEventListener(
            "click",
            () => {
                const nextEnabled = !CONFIG.fakeTimeEnabled;
                updateFakeTargetMinutes(readMinutesFromMenu(), "bật/tắt Fake");
                CONFIG.fakeTimeEnabled = nextEnabled;
                // Only an explicit OFF/ON mode change starts a new timeline.
                resetFakeExamTimer("fake-toggle");

                lastProcessedKey =
                    null;

                saveMenuConfig();
                updateOLMMenuStatus();

                menuToast(
                    CONFIG.fakeTimeEnabled
                        ? `Fake thời gian: ${CONFIG.fakeTotalMinutes} phút`
                        : "Fake thời gian: TẮT"
                );
            }
        );

        minutes?.addEventListener(
            "change",
            () => {
                updateFakeTargetMinutes(readMinutesFromMenu(), "đổi phút trên menu");
                minutes.value = String(CONFIG.fakeTotalMinutes);
                // Do NOT clear lastProcessedKey or restart the timer.
                saveMenuConfig();
                updateOLMMenuStatus();
            }
        );

        minimize?.addEventListener("click", () => {
            setOLMMenuMode(
                OLM_MENU_LAYOUT.mode === "mini" ? "full" : "mini"
            );
        });

        close?.addEventListener("click", () => {
            setOLMMenuMode("hidden");
            menuToast("Menu đã đóng • nhấn icon OLM để mở lại");
        });

        launcher?.addEventListener("click", () => {
            if (OLM_MENU_DRAG_BLOCK_CLICK) {
                OLM_MENU_DRAG_BLOCK_CLICK = false;
                return;
            }
            setOLMMenuMode(
                OLM_MENU_LAYOUT.beforeHiddenMode || "mini"
            );
        });

        save?.addEventListener(
            "click",
            () => {
                updateFakeTargetMinutes(readMinutesFromMenu(), "lưu cài đặt");
                if (minutes) {
                    minutes.value = String(CONFIG.fakeTotalMinutes);
                }
                // Saving never restarts elapsed time or repeats an answer.
                saveMenuConfig();
                updateOLMMenuStatus();

                menuToast(
                    "✓ Đã lưu cài đặt"
                );
            }
        );

        run?.addEventListener(
            "click",
            async () => {
                updateFakeTargetMinutes(readMinutesFromMenu(), "chạy một câu");
                saveMenuConfig();

                // The underlying processCurrentQuestion(true) already supports
                // running just one question while the automatic loop is OFF.
                // Do not toggle CONFIG.auto or restart the background runner.
                if (busy) {
                    menuToast("Đang xử lý, vui lòng chờ");
                    return;
                }

                lastProcessedKey =
                    null;

                menuToast(
                    CONFIG.fakeTimeEnabled
                        ? "▶ Câu hiện tại sẽ chạy theo lịch chờ thực"
                        : "▶ Đang chạy câu hiện tại"
                );

                // A manual run can work with Auto OFF, but respects Fake Time.
                const ok =
                    await processCurrentQuestion(
                        true
                    );

                menuToast(
                    ok
                        ? "✓ Xử lý xong câu hiện tại"
                        : "Chưa xử lý được câu hiện tại"
                );

                updateOLMMenuStatus();
            }
        );

        installOLMMenuExtraControls(root);
        installOLMReferenceGoldUI(root);
        updateOLMMenuStatus();

        setInterval(
            updateOLMMenuStatus,
            500
        );

        log(
            "OLM Auto Menu mounted"
        );
    }

    createOLMAutoMenu();

    // ============================================================
    // PUBLIC CONTROL
    // ============================================================

    window.OLM_AUTO = {

        enable() {
            CONFIG.auto =
                true;

            lastProcessedKey =
                null;

            log(
                "AUTO ON"
            );

            saveMenuConfig();
            updateOLMMenuStatus();

            return true;
        },

        disable() {
            CONFIG.auto =
                false;

            log(
                "AUTO OFF"
            );

            // Stopping Auto does not erase elapsed time.
            saveMenuConfig();
            updateOLMMenuStatus();

            return true;
        },

        async runOnce() {
            return await processCurrentQuestion(
                true
            );
        },

        reset() {
            lastProcessedKey =
                null;

            resetFakeExamTimer(
                "api-reset"
            );

            return true;
        },

        status() {
            const detected =
                detectCurrentHandler();

            const context =
                detected?.context ||
                null;

            return {
                version:
                    "1.5.8",

                auto:
                    CONFIG.auto,

                busy,

                questions:
                    QUESTION_BANK.length,

                sortListQuestions:
                    SORT_LIST_BY_INDEX.size,

                menuMode:
                    OLM_MENU_LAYOUT.mode,

                menuMetrics:
                    getOLMMenuMetricsSnapshot(),

                currentType:
                    context?.type ||
                    null,

                currentIds:
                    context?.host
                        ? getHostQuestionIds(
                            context.host
                        )
                        : [],

                lastProcessedKey,

                handlers:
                    HANDLERS.map(
                        x =>
                            x.type
                    ),

                fakeTime: {
                    enabled:
                        CONFIG.fakeTimeEnabled,

                    totalMinutes:
                        CONFIG.fakeTotalMinutes,

                    startedAt:
                        FAKE_EXAM.startedAt,

                    targetEndAt:
                        FAKE_EXAM.targetEndAt,

                    totalQuestions:
                        FAKE_EXAM.totalQuestions,

                    startQuestion:
                        FAKE_EXAM.startQuestion,

                    waiting:
                        !!FAKE_EXAM.waitingKey,

                    remainingMs:
                        FAKE_EXAM.targetEndAt
                            ? Math.max(0, FAKE_EXAM.targetEndAt - Date.now())
                            : 0,
                    elapsedMs: FAKE_EXAM.startedAt
                        ? Math.max(0, Date.now() - FAKE_EXAM.startedAt) : 0,
                    scheduleBaseAt: FAKE_EXAM.scheduleBaseAt,
                    waitingUntil: FAKE_EXAM.waitingUntil,
                    totalKnown: FAKE_EXAM.totalKnown,
                    sessionUrlKey: FAKE_EXAM.urlKey
                },

                KAS:
                    !!window.KAS,

                KaTeX:
                    !!window.katex
            };
        },

        questions() {
            return QUESTION_BANK;
        },

        current() {
            return (
                detectCurrentHandler()
                    ?.context ||
                null
            );
        },

        debugCurrent,

        debugSingleChoice,

        debugTrueFalse,

        debugGroupList,

        debugTwoList,

        debugDragText,

        debugSelectText,

        debugSortList,

        debugFillMe,

        fillMeAnswers() {
            const host =
                getActiveFillMeHost();

            if (!host) {
                console.warn(
                    "[OLM AUTO] Không có fill-me host"
                );

                return null;
            }

            const context =
                getFillMeContext();

            const expected =
                context?.expected ||
                [];

            const inputs =
                getFillMeInputs(
                    host
                );

            console.log(
                "FILL-ME correctAnswer:",
                host?.correctAnswer
            );

            console.log(
                "FILL-ME userAnswer:",
                host?.userAnswer
            );

            try {
                console.log(
                    "FILL-ME getUserAnswer():",
                    typeof host
                        ?.getUserAnswer ===
                    "function"
                        ? host.getUserAnswer()
                        : "N/A"
                );
            } catch {}

            console.table(
                expected.map(
                    item => {
                        const inputInfo =
                            inputs.find(
                                input =>
                                    input.index ===
                                    item.index
                            );

                        return {
                            index:
                                item.index,

                            answer:
                                item.answer,

                            alternatives:
                                item.alternatives.join(
                                    " | "
                                ),

                            inputValue:
                                String(
                                    inputInfo?.input
                                        ?.value ??
                                    ""
                                ),

                            userAnswer:
                                getFillMeUserAnswerValue(
                                    host,
                                    item.index
                                )
                        };
                    }
                )
            );

            return expected;
        },

        twoListAnswers() {
            const host =
                getActiveTwoListHost();

            if (!host) {
                console.warn(
                    "[OLM AUTO] Không có two-list host"
                );

                return null;
            }

            const mappings =
                getTwoListMappings(
                    host
                );

            console.log(
                "TWO-LIST json_question_init:",
                host?.json_question_init
            );

            console.log(
                "TWO-LIST userAnswer:",
                host?.userAnswer
            );

            console.table(
                mappings.map(
                    mapping => ({
                        ind:
                            mapping.ind,

                        pairID:
                            mapping.pairID,

                        pairTexts:
                            mapping.pairTexts
                                .join(
                                    " <=> "
                                ),

                        currentStoredId:
                            getTwoListUserAnswerValue(
                                host,
                                mapping.ind
                            ),

                        blankText:
                            getTwoListBlankDisplayText(
                                host,
                                mapping.ind
                            ),

                        correct:
                            isTwoListMappingSatisfied(
                                host,
                                mapping
                            )
                    })
                )
            );

            return mappings;
        },

        dragTextAnswers() {
            const host =
                getActiveDragTextHost();

            if (!host) {
                console.warn(
                    "[OLM AUTO] Không có drag-text host"
                );

                return null;
            }

            const expected =
                getDragTextExpectedAnswers(
                    host
                );

            const originalNodes =
                getDragTextOriginalNodes(
                    host
                );

            const order =
                getDragTextOrder(
                    host,
                    originalNodes.length
                );

            console.log(
                "DRAG-TEXT answerCorrect:",
                host.answerCorrect
            );

            console.log(
                "DRAG-TEXT answerDataParams.order:",
                order
            );

            console.table(
                expected.map(
                    item => ({
                        blankIndex:
                            item.blankIndex,

                        originalIndex:
                            item.originalIndex,

                        popupIndex:
                            item.popupIndex,

                        answer:
                            item.answer
                    })
                )
            );

            return expected;
        },

        tfAnswers() {
            const host =
                getActiveTrueFalseHost();

            if (!host) {
                console.warn(
                    "[OLM AUTO] Không có true-false host"
                );

                return null;
            }

            const mapped =
                getTrueFalseMappedAnswers(
                    host
                );

            const orderPayload =
                getTrueFalseOrderPayload(
                    host,
                    mapped.length
                );

            console.log(
                "TF mapCorrectAnswer:",
                host.mapCorrectAnswer
            );

            console.log(
                "TF answerDataParams.order:",
                orderPayload?.order ||
                "identity"
            );

            console.table(
                mapped.map(
                    item => ({
                        domIndex:
                            item.domIndex,

                        originalIndex:
                            item.originalIndex,

                        answer:
                            item.correct
                                ? "Đ"
                                : "S"
                    })
                )
            );

            return mapped;
        },

        setFakeTime(enabled, minutes = CONFIG.fakeTotalMinutes) {
            const wasEnabled = CONFIG.fakeTimeEnabled;
            updateFakeTargetMinutes(minutes, "api-setFakeTime");
            CONFIG.fakeTimeEnabled = !!enabled;
            // An actual toggle starts/stops the session; changing just the
            // minutes preserves the original startedAt and elapsed duration.
            if (wasEnabled !== CONFIG.fakeTimeEnabled) {
                resetFakeExamTimer("api-toggle-Fake");
                lastProcessedKey = null;
            }
            saveMenuConfig();
            updateOLMMenuStatus();
            return {
                enabled: CONFIG.fakeTimeEnabled,
                minutes: CONFIG.fakeTotalMinutes,
                startedAt: FAKE_EXAM.startedAt,
                targetEndAt: FAKE_EXAM.targetEndAt
            };
        },

        resetFakeTime() {
            resetFakeExamTimer(
                "api-resetFakeTime"
            );

            return true;
        },

        fakeTimeDiagnostics() {
            // This accessor does not trigger the scheduler or API fetching.
            return getFakeExamDiagnosticSnapshot();
        },

        showMenu() {
            return setOLMMenuMode(
                OLM_MENU_LAYOUT.beforeHiddenMode || "mini"
            );
        },

        hideMenu() {
            return setOLMMenuMode("hidden");
        },

        menuVisibility() {
            const root = OLM_MENU_UI?.shadowRoot;
            const menu = root?.getElementById("menu");
            const launcher = root?.getElementById("launcher");
            return {
                mode: OLM_MENU_LAYOUT.mode,
                preferredWhenOpened: OLM_MENU_LAYOUT.beforeHiddenMode,
                panelVisible: !!menu && !menu.classList.contains("hidden"),
                launcherVisible: !!launcher && launcher.classList.contains("show"),
                rememberPosition: OLM_MENU_LAYOUT.x != null && OLM_MENU_LAYOUT.y != null
            };
        },

        expandMenu() {
            return setOLMMenuMode("full");
        },

        minimizeMenu() {
            return setOLMMenuMode("mini");
        },

        menuMetrics() {
            return getOLMMenuMetricsSnapshot();
        },

        resetMenuMetrics() {
            resetOLMMenuMetrics();
            return true;
        },

        mathNorm,

        equivalent(
            a,
            b
        ) {
            return {
                equal:
                    answersEquivalent(
                        a,
                        b
                    ),

                a:
                    mathNorm(
                        a
                    ),

                b:
                    mathNorm(
                        b
                    ),

                looseA:
                    mathLooseNorm(
                        a
                    ),

                looseB:
                    mathLooseNorm(
                        b
                    ),

                kas:
                    kasEqual(
                        a,
                        b
                    )
            };
        }
    };

    log(
        "Script READY v1.5.8 - Royal Gold functional UI, elapsed-time scheduler, 8 handlers, menu closed on reload"
    );

})();
