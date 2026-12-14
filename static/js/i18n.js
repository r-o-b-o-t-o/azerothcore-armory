(() => {
	const STORAGE_KEY = "armory_lang";
	const AOWOW_DOMAINS = { en: "en", fr: "fr", de: "de", "zh-cn": "cn", "zh-tw": "cn", es: "es", "es-mx": "es", ru: "ru" };
	const data = typeof handlebarsData !== "undefined" ? handlebarsData : {};
	const locales = data.locales || {};
	const installed = Object.keys(locales);

	function normalizeLang(code) {
		if (!code || typeof code !== "string") return "";
		const lower = code.trim().toLowerCase();
		if (installed.includes(lower)) return lower;
		const short = lower.split("-")[0];
		return installed.includes(short) ? short : "";
	}

	function resolveInitialLang() {
		try {
			const saved = normalizeLang(window.localStorage.getItem(STORAGE_KEY));
			if (saved) return saved;
		} catch (e) {}
		const langs = Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages : [navigator.language];
		for (const c of langs) {
			const m = normalizeLang(c);
			if (m) return m;
		}
		return normalizeLang(data.defaultLanguage) || normalizeLang("en") || installed[0] || "en";
	}

	function lookup(dict, key) {
		if (!dict || !key) return undefined;
		const dot = key.indexOf(".");
		if (dot !== -1) {
			const ns = key.slice(0, dot);
			const rest = key.slice(dot + 1);
			if (dict[ns] && typeof dict[ns] === "object" && Object.prototype.hasOwnProperty.call(dict[ns], rest)) {
				return dict[ns][rest];
			}
		}
		let cur = dict;
		for (const p of key.split(".")) {
			if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, p)) cur = cur[p];
			else return undefined;
		}
		return cur;
	}

	let currentLang = resolveInitialLang();

	function t(key, fallback) {
		for (const code of [currentLang, normalizeLang(data.defaultLanguage), "en"]) {
			const val = code && locales[code] ? lookup(locales[code].strings, key) : undefined;
			if (typeof val === "string") return val;
		}
		return fallback !== undefined ? fallback : key;
	}

	function getAowowUrl() {
		const map = data.aowowLocales || {};
		if (typeof map[currentLang] === "string" && map[currentLang].trim() !== "") return map[currentLang].replace(/\/+$/, "");
		const fb = (data.aowowFallbackLanguage || "en").toLowerCase();
		if (typeof map[fb] === "string" && map[fb].trim() !== "") return map[fb].replace(/\/+$/, "");
		return (data.aowow || "").replace(/\/+$/, "");
	}

	function aowowLink(query) {
		const base = getAowowUrl();
		const q = query.startsWith("?") ? query : `?${query}`;
		const map = data.aowowLocales || {};
		const hasDedicatedUrl = typeof map[currentLang] === "string" && map[currentLang].trim() !== "";
		const domainCode = AOWOW_DOMAINS[currentLang] || AOWOW_DOMAINS[currentLang.split("-")[0]] || "";
		if (!hasDedicatedUrl && data.aowowUseLocaleParam !== false && domainCode && domainCode !== "en") {
			return `${base}/${q}&domain=${encodeURIComponent(domainCode)}`;
		}
		return `${base}/${q}`;
	}

	function aowowPowerScriptUrl() {
		const base = getAowowUrl();
		const map = data.aowowLocales || {};
		const hasDedicatedUrl = typeof map[currentLang] === "string" && map[currentLang].trim() !== "";
		const domainCode = AOWOW_DOMAINS[currentLang] || AOWOW_DOMAINS[currentLang.split("-")[0]] || "";
		if (
			!hasDedicatedUrl &&
			data.aowowUseLocaleParam !== false &&
			domainCode &&
			domainCode !== "en" &&
			typeof window.aowow_tooltips === "object" &&
			window.aowow_tooltips !== null
		) {
			window.aowow_tooltips.domain = domainCode;
		}
		return `${base}/static/widgets/power.js`;
	}

	function translateSkill(id, fallback) {
		const key = String(id || "");
		if (!key) return fallback || "";
		for (const code of [currentLang, normalizeLang(data.defaultLanguage), "en"]) {
			const map = code && locales[code] && locales[code].strings ? locales[code].strings.skills : null;
			if (map && typeof map[key] === "string" && map[key] !== "") return map[key];
		}
		return fallback !== undefined ? fallback : key;
	}

	const recipeCache = {};
	function loadRecipeTranslations() {
		const lang = currentLang;
		if (!lang || lang === "en") return Promise.resolve({});
		if (recipeCache[lang]) return recipeCache[lang];
		const root = (data.websiteRoot || "").replace(/\/+$/, "");
		recipeCache[lang] = fetch(`${root}/locales/recipes-${encodeURIComponent(lang)}.json`)
			.then((r) => (r.ok ? r.json() : {}))
			.catch(() => ({}));
		return recipeCache[lang];
	}
	function translateRecipe(spellId, fallback, dict) {
		const key = String(spellId || "");
		if (dict && typeof dict[key] === "string" && dict[key] !== "") return dict[key];
		return fallback !== undefined ? fallback : key;
	}

	function applyTranslations(root) {
		const scope = root || document;
		scope.querySelectorAll("[data-i18n]").forEach((el) => {
			const key = el.getAttribute("data-i18n");
			if (key) el.textContent = t(key, el.textContent);
		});
		scope.querySelectorAll("[data-i18n-label]").forEach((el) => {
			const key = el.getAttribute("data-i18n-label");
			if (key) el.setAttribute("label", t(key, el.getAttribute("label") || ""));
		});
		scope.querySelectorAll("[data-skill-id]").forEach((el) => {
			const id = el.getAttribute("data-skill-id");
			if (id) el.textContent = translateSkill(id, el.textContent);
		});
		scope.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
			const key = el.getAttribute("data-i18n-placeholder");
			if (key) el.setAttribute("placeholder", t(key, el.getAttribute("placeholder") || ""));
		});
	}

	function setLanguage(lang, reload) {
		const normalized = normalizeLang(lang);
		if (!normalized) return;
		currentLang = normalized;
		try {
			window.localStorage.setItem(STORAGE_KEY, currentLang);
		} catch (e) {}
		document.documentElement.lang = currentLang;
		if (reload) window.location.reload();
		else applyTranslations(document);
	}

	function dtLanguage() {
		const dt =
			(locales[currentLang] && lookup(locales[currentLang].strings, "datatables")) ||
			(locales.en && lookup(locales.en.strings, "datatables"));
		return dt && typeof dt === "object" ? dt : {};
	}

	document.documentElement.lang = currentLang;
	window.armoryI18n = {
		getLanguage: () => currentLang,
		setLanguage,
		t,
		translateSkill,
		loadRecipeTranslations,
		translateRecipe,
		getAowowUrl,
		aowowLink,
		aowowPowerScriptUrl,
		applyTranslations,
		dtLanguage,
	};

	document.addEventListener("DOMContentLoaded", () => {
		const selector = document.getElementById("armory-language-select");
		if (selector) {
			selector.value = currentLang;
			selector.addEventListener("change", (ev) => setLanguage(ev.target.value, true));
		}
		applyTranslations(document);
	});
})();
