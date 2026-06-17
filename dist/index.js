#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const playwright_1 = require("playwright");
// ─── Browser Management ───────────────────────────────────────────────────────
let browser = null;
let page = null;
async function getBrowser() {
    if (browser)
        return browser;
    const cdpUrl = process.env.BROWSERBASE_CDP_URL;
    if (cdpUrl) {
        browser = await playwright_1.chromium.connectOverCDP(cdpUrl);
    }
    else {
        browser = await playwright_1.chromium.launch({ headless: true });
    }
    return browser;
}
async function getPage() {
    if (page && !page.isClosed())
        return page;
    const b = await getBrowser();
    const context = await b.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    page = await context.newPage();
    return page;
}
async function closeBrowser() {
    if (browser) {
        await browser.close();
        browser = null;
        page = null;
    }
}
// ─── Helper Utilities ─────────────────────────────────────────────────────────
async function waitAndExtract(p, selector, timeout = 5000) {
    try {
        await p.waitForSelector(selector, { timeout });
        return (await p.$eval(selector, (el) => el.textContent || "")).trim();
    }
    catch {
        return "";
    }
}
async function safeNavigate(p, url) {
    try {
        await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        return true;
    }
    catch {
        return false;
    }
}
async function searchCourses(args) {
    const { query, difficulty, language = "en", limit = 10 } = args;
    const p = await getPage();
    // Build search URL
    const params = new URLSearchParams({ query });
    if (difficulty && difficulty !== "mixed") {
        params.set("difficultyLevel", difficulty.toUpperCase());
    }
    if (language) {
        params.set("language", language);
    }
    params.set("productTypeDescription", "Courses");
    const url = `https://www.coursera.org/search?${params.toString()}`;
    const ok = await safeNavigate(p, url);
    if (!ok)
        return JSON.stringify({ error: "Failed to load Coursera search" });
    // Wait for results
    await p.waitForTimeout(3000);
    const courses = await p.evaluate((maxResults) => {
        const results = [];
        // Try multiple selectors for course cards
        const cards = document.querySelectorAll("[data-testid='product-card'], .ProductCard, li[class*='ais-Hits']");
        cards.forEach((card, idx) => {
            if (idx >= maxResults)
                return;
            const titleEl = card.querySelector("h2, h3, [class*='title'], [class*='Title']") ||
                card.querySelector("a[href*='/learn/']");
            const title = titleEl?.textContent?.trim() || "";
            const linkEl = card.querySelector("a[href*='/learn/']");
            const href = linkEl?.getAttribute("href") || "";
            const courseUrl = href.startsWith("http")
                ? href
                : `https://www.coursera.org${href}`;
            const ratingEl = card.querySelector("[class*='rating'], [class*='Rating'], [aria-label*='stars']");
            const rating = ratingEl?.textContent?.trim() || "N/A";
            const enrollEl = card.querySelector("[class*='enroll'], [class*='Enroll'], [class*='student']");
            const enrollments = enrollEl?.textContent?.trim() || "N/A";
            const diffEl = card.querySelector("[class*='difficulty'], [class*='Difficulty'], [class*='level']");
            const diff = diffEl?.textContent?.trim() || "N/A";
            const providerEl = card.querySelector("[class*='partner'], [class*='Partner'], [class*='org']");
            const provider = providerEl?.textContent?.trim() || "N/A";
            if (title && courseUrl.includes("coursera.org")) {
                results.push({
                    title,
                    provider,
                    rating,
                    enrollments,
                    duration: "N/A",
                    difficulty: diff,
                    url: courseUrl,
                });
            }
        });
        return results;
    }, limit);
    if (courses.length === 0) {
        // Fallback: extract any course links
        const links = await p.evaluate(() => {
            const anchors = document.querySelectorAll("a[href*='/learn/']");
            const seen = new Set();
            const items = [];
            anchors.forEach((a) => {
                const href = a.getAttribute("href") || "";
                const url = href.startsWith("http")
                    ? href
                    : `https://www.coursera.org${href}`;
                const title = a.textContent?.trim() || "";
                if (title && !seen.has(url)) {
                    seen.add(url);
                    items.push({ title, url });
                }
            });
            return items.slice(0, 10);
        });
        return JSON.stringify({
            query,
            results: links,
            note: "Basic results extracted — detailed metadata unavailable",
        });
    }
    return JSON.stringify({ query, total: courses.length, results: courses });
}
async function getCourseDetails(args) {
    const { course_url } = args;
    // Normalize URL
    const url = course_url.startsWith("http")
        ? course_url
        : `https://www.coursera.org${course_url}`;
    const p = await getPage();
    const ok = await safeNavigate(p, url);
    if (!ok)
        return JSON.stringify({ error: "Failed to load course page", url });
    await p.waitForTimeout(3000);
    const details = await p.evaluate(() => {
        const getText = (sel) => document.querySelector(sel)?.textContent?.trim() || "";
        const getAll = (sel) => Array.from(document.querySelectorAll(sel)).map((el) => el.textContent?.trim() || "");
        // Title
        const title = getText("h1") ||
            getText("[class*='title']") ||
            document.title.replace(" | Coursera", "");
        // Instructors
        const instructors = getAll("[class*='instructor'] h3, [class*='instructor'] [class*='name'], [data-testid='instructor-name']").filter(Boolean);
        // Description
        const description = getText(".description") ||
            getText("[class*='description']") ||
            getText("p[class*='body']") ||
            getText("[data-testid='course-description']");
        // Rating
        const rating = getText("[class*='rating-text']") ||
            getText("[aria-label*='stars']") ||
            getText("[class*='reviewCount']");
        // Duration / effort
        const duration = getText("[class*='week']") ||
            getText("[class*='duration']") ||
            getText("[class*='hours']");
        // Difficulty
        const difficulty = getText("[class*='difficulty']") ||
            getText("[class*='level']") ||
            getText("[class*='Difficulty']");
        // Enrollments
        const enrollments = getText("[class*='enrollment']") ||
            getText("[class*='enrolled']") ||
            getText("[class*='learner']");
        // Syllabus / modules
        const modules = getAll("[class*='module'] h3, [class*='week'] h3, [data-testid='week-title'], [class*='syllabus'] h3")
            .filter(Boolean)
            .slice(0, 20);
        // Skills
        const skills = getAll("[class*='skill'], [data-testid='skill'], [class*='Skills'] li")
            .filter(Boolean)
            .slice(0, 20);
        // Certificate info
        const certificate = getText("[class*='certificate']") ||
            getText("[class*='Certificate']") ||
            "";
        return {
            title,
            instructors,
            description: description.slice(0, 1000),
            rating,
            duration,
            difficulty,
            enrollments,
            modules,
            skills,
            certificate,
            url: window.location.href,
        };
    });
    return JSON.stringify(details, null, 2);
}
async function enrollCourse(args) {
    const { course_url } = args;
    const email = args.email || process.env.COURSERA_EMAIL;
    const password = args.password || process.env.COURSERA_PASSWORD;
    if (!email || !password) {
        return JSON.stringify({
            error: "Authentication required. Set COURSERA_EMAIL and COURSERA_PASSWORD environment variables, or pass email/password arguments.",
        });
    }
    const url = course_url.startsWith("http")
        ? course_url
        : `https://www.coursera.org${course_url}`;
    const p = await getPage();
    // Check if already logged in
    await safeNavigate(p, "https://www.coursera.org");
    const isLoggedIn = await p
        .$("[data-testid='user-avatar'], [class*='user-menu']")
        .then((el) => !!el)
        .catch(() => false);
    if (!isLoggedIn) {
        // Navigate to login
        const loginOk = await safeNavigate(p, "https://www.coursera.org/login?skipMultipleRedirectCheck=true");
        if (!loginOk)
            return JSON.stringify({ error: "Failed to load login page" });
        await p.waitForTimeout(2000);
        try {
            // Fill email
            await p.waitForSelector("#email, input[name='email'], input[type='email']", {
                timeout: 10000,
            });
            await p.fill("#email, input[name='email'], input[type='email']", email);
            // Fill password
            await p.fill("#password, input[name='password'], input[type='password']", password);
            // Submit
            await p.click("button[type='submit'], [data-testid='login-btn'], button[class*='login']");
            await p.waitForTimeout(4000);
            // Check login result
            const currentUrl = p.url();
            if (currentUrl.includes("login") || currentUrl.includes("authProvider")) {
                return JSON.stringify({
                    error: "Login failed. Please check your credentials.",
                });
            }
        }
        catch (e) {
            return JSON.stringify({
                error: `Login process failed: ${e instanceof Error ? e.message : String(e)}`,
            });
        }
    }
    // Navigate to course
    await safeNavigate(p, url);
    await p.waitForTimeout(3000);
    const courseTitle = await waitAndExtract(p, "h1");
    // Look for enroll button
    try {
        const enrollBtn = await p.$("button[data-testid='enroll-btn'], button[class*='enroll'], a[class*='enroll'], [data-testid='enroll-button']");
        // SAFETY GATE: enrollment can start a paid subscription / free trial that
        // later bills. Do NOT click enroll unless the caller explicitly confirmed.
        if (enrollBtn && args.confirm !== true) {
            const enrollLabel = await enrollBtn
                .textContent()
                .then((t) => (t ?? "").trim())
                .catch(() => "");
            return JSON.stringify({
                success: false,
                preview: true,
                status: "preview",
                course: courseTitle,
                course_url: url,
                enroll_button: enrollLabel || "Enroll",
                message: "PREVIEW only: an enroll option was found but NOT clicked, so you were NOT enrolled " +
                    "and nothing was charged. Enrollment may start a paid plan or free trial that later bills. " +
                    "Call enroll_course again with confirm:true to actually enroll.",
            });
        }
        if (!enrollBtn) {
            // Check if already enrolled
            const alreadyEnrolled = await p.$("[class*='go-to-course'], button[class*='resume'], a[href*='/learn/'][href*='/home']");
            if (alreadyEnrolled) {
                return JSON.stringify({
                    success: true,
                    message: `Already enrolled in: ${courseTitle}`,
                    status: "already_enrolled",
                });
            }
            return JSON.stringify({
                error: "Enroll button not found. Course may require payment or special access.",
                course: courseTitle,
                url,
            });
        }
        await enrollBtn.click();
        await p.waitForTimeout(3000);
        // Handle any confirmation modals
        const confirmBtn = await p.$("button[data-testid='confirm-enroll'], button[class*='confirm'], button[class*='free-trial']");
        if (confirmBtn) {
            await confirmBtn.click();
            await p.waitForTimeout(3000);
        }
        // VERIFY-OR-FAIL-LOUD: confirm enrollment actually took effect by reading a
        // real on-page signal (enrolled state / go-to-course / success message)
        // rather than assuming success because we clicked a button.
        const enrolledNow = await p
            .$("[class*='go-to-course'], button[class*='resume'], a[href*='/learn/'][href*='/home'], [class*='enrolled'], [class*='enrollment-confirmation'], [class*='success']")
            .then((el) => !!el)
            .catch(() => false);
        if (!enrolledNow) {
            return JSON.stringify({
                success: false,
                status: "unknown",
                course: courseTitle,
                course_url: url,
                message: "Enroll was clicked but enrollment could NOT be confirmed from the page. " +
                    "Status is UNKNOWN \u2014 it may have failed or may require payment/extra steps. " +
                    "Check your Coursera account before retrying.",
            });
        }
        return JSON.stringify({
            success: true,
            status: "enrolled",
            message: `Successfully enrolled in: ${courseTitle}`,
            course_url: url,
        });
    }
    catch (e) {
        return JSON.stringify({
            error: `Enrollment failed: ${e instanceof Error ? e.message : String(e)}`,
            course: courseTitle,
        });
    }
}
async function getMyCourses(args) {
    const email = args.email || process.env.COURSERA_EMAIL;
    const password = args.password || process.env.COURSERA_PASSWORD;
    if (!email || !password) {
        return JSON.stringify({
            error: "Authentication required. Set COURSERA_EMAIL and COURSERA_PASSWORD environment variables.",
        });
    }
    const p = await getPage();
    // Login if needed
    await safeNavigate(p, "https://www.coursera.org");
    await p.waitForTimeout(2000);
    const isLoggedIn = await p
        .$("[data-testid='user-avatar'], [class*='user-menu'], [class*='logged-in']")
        .then((el) => !!el)
        .catch(() => false);
    if (!isLoggedIn) {
        await safeNavigate(p, "https://www.coursera.org/login?skipMultipleRedirectCheck=true");
        await p.waitForTimeout(2000);
        try {
            await p.waitForSelector("input[name='email'], input[type='email']", {
                timeout: 10000,
            });
            await p.fill("input[name='email'], input[type='email']", email);
            await p.fill("input[name='password'], input[type='password']", password);
            await p.click("button[type='submit']");
            await p.waitForTimeout(5000);
        }
        catch (e) {
            return JSON.stringify({
                error: `Login failed: ${e instanceof Error ? e.message : String(e)}`,
            });
        }
    }
    // Navigate to my learning dashboard
    await safeNavigate(p, "https://www.coursera.org/my-learning");
    await p.waitForTimeout(4000);
    const courses = await p.evaluate(() => {
        const items = [];
        // Try various card selectors for enrolled courses
        const cards = document.querySelectorAll("[data-testid='my-learning-item'], [class*='course-item'], [class*='CourseItem'], [class*='learning-card']");
        cards.forEach((card) => {
            const titleEl = card.querySelector("h2, h3, [class*='title'], [class*='Title'], a");
            const title = titleEl?.textContent?.trim() || "";
            const linkEl = card.querySelector("a[href*='/learn/']");
            const href = linkEl?.getAttribute("href") || "";
            const url = href.startsWith("http")
                ? href
                : `https://www.coursera.org${href}`;
            const progressEl = card.querySelector("[class*='progress'], [aria-label*='%'], [class*='Progress']");
            const progress = progressEl?.getAttribute("aria-label") ||
                progressEl?.textContent?.trim() ||
                "0%";
            const providerEl = card.querySelector("[class*='partner'], [class*='org']");
            const provider = providerEl?.textContent?.trim() || "N/A";
            const lastEl = card.querySelector("[class*='last-accessed'], [class*='date'], [class*='time']");
            const lastAccessed = lastEl?.textContent?.trim() || "N/A";
            const statusEl = card.querySelector("[class*='status'], [class*='completed'], [class*='inProgress']");
            const status = statusEl?.textContent?.trim() || "In Progress";
            if (title) {
                items.push({ title, provider, progress, lastAccessed, url, status });
            }
        });
        return items;
    });
    if (courses.length === 0) {
        // Fallback: get all learn links
        const links = await p.evaluate(() => {
            const anchors = document.querySelectorAll("a[href*='/learn/']");
            const seen = new Set();
            const items = [];
            anchors.forEach((a) => {
                const href = a.getAttribute("href") || "";
                const url = href.startsWith("http")
                    ? href
                    : `https://www.coursera.org${href}`;
                const title = a.textContent?.trim() || "";
                if (title && !seen.has(url) && title.length > 5) {
                    seen.add(url);
                    items.push({ title, url });
                }
            });
            return items.slice(0, 20);
        });
        return JSON.stringify({
            enrolled_courses: links,
            note: "Basic list extracted — detailed progress data unavailable",
        });
    }
    return JSON.stringify({
        total_enrolled: courses.length,
        courses,
    });
}
async function getCertificates(args) {
    const email = args.email || process.env.COURSERA_EMAIL;
    const password = args.password || process.env.COURSERA_PASSWORD;
    if (!email || !password) {
        return JSON.stringify({
            error: "Authentication required. Set COURSERA_EMAIL and COURSERA_PASSWORD environment variables.",
        });
    }
    const p = await getPage();
    // Login if needed
    await safeNavigate(p, "https://www.coursera.org");
    await p.waitForTimeout(2000);
    const isLoggedIn = await p
        .$("[data-testid='user-avatar'], [class*='user-menu']")
        .then((el) => !!el)
        .catch(() => false);
    if (!isLoggedIn) {
        await safeNavigate(p, "https://www.coursera.org/login?skipMultipleRedirectCheck=true");
        await p.waitForTimeout(2000);
        try {
            await p.waitForSelector("input[name='email'], input[type='email']", {
                timeout: 10000,
            });
            await p.fill("input[name='email'], input[type='email']", email);
            await p.fill("input[name='password'], input[type='password']", password);
            await p.click("button[type='submit']");
            await p.waitForTimeout(5000);
        }
        catch (e) {
            return JSON.stringify({
                error: `Login failed: ${e instanceof Error ? e.message : String(e)}`,
            });
        }
    }
    // Navigate to accomplishments page
    await safeNavigate(p, "https://www.coursera.org/accomplishments");
    await p.waitForTimeout(4000);
    const certificates = await p.evaluate(() => {
        const certs = [];
        // Selector variations for certificate cards
        const cards = document.querySelectorAll("[data-testid='certificate-card'], [class*='certificate'], [class*='Certificate'], [class*='accomplishment']");
        cards.forEach((card) => {
            const titleEl = card.querySelector("h2, h3, [class*='title'], [class*='Title']");
            const title = titleEl?.textContent?.trim() || "";
            const issuerEl = card.querySelector("[class*='partner'], [class*='issuer'], [class*='org']");
            const issuer = issuerEl?.textContent?.trim() || "Coursera";
            const dateEl = card.querySelector("[class*='date'], [class*='Date'], [class*='issued'], time");
            const date = dateEl?.textContent?.trim() || "N/A";
            const certLinkEl = card.querySelector("a[href*='coursera.org/verify'], a[href*='/certificate'], a[class*='cert']");
            const certificate_url = certLinkEl?.getAttribute("href") || "";
            const verifyEl = card.querySelector("a[href*='coursera.org/verify']");
            const verification_url = verifyEl?.getAttribute("href") || certificate_url;
            if (title) {
                certs.push({ title, issuer, date, certificate_url, verification_url });
            }
        });
        return certs;
    });
    // Also look for any certificate links directly
    if (certificates.length === 0) {
        const certLinks = await p.evaluate(() => {
            const links = [];
            const anchors = document.querySelectorAll("a[href*='coursera.org/verify'], a[href*='/certificate']");
            anchors.forEach((a) => {
                const text = a.textContent?.trim() || "Certificate";
                const href = a.getAttribute("href") || "";
                const url = href.startsWith("http")
                    ? href
                    : `https://www.coursera.org${href}`;
                links.push({ text, url });
            });
            return links;
        });
        return JSON.stringify({
            certificates: certLinks,
            note: "Basic certificate links extracted",
        });
    }
    return JSON.stringify({
        total_certificates: certificates.length,
        certificates,
    });
}
// ─── MCP Server Setup ──────────────────────────────────────────────────────────
const tools = [
    {
        name: "search_courses",
        description: "Search Coursera for courses by topic, skill, or keyword. Returns course titles, providers, ratings, difficulty, and URLs.",
        inputSchema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: "Search query — topic, skill, or keyword (e.g. 'machine learning', 'Python for beginners', 'data science')",
                },
                difficulty: {
                    type: "string",
                    enum: ["beginner", "intermediate", "advanced", "mixed"],
                    description: "Filter by difficulty level (optional)",
                },
                language: {
                    type: "string",
                    description: "Course language code (default: 'en')",
                },
                limit: {
                    type: "number",
                    description: "Max number of results to return (default: 10, max: 25)",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "get_course_details",
        description: "Get detailed information about a specific Coursera course including syllabus, instructor, duration, skills, and reviews.",
        inputSchema: {
            type: "object",
            properties: {
                course_url: {
                    type: "string",
                    description: "Full URL or path of the course (e.g. 'https://www.coursera.org/learn/machine-learning' or '/learn/machine-learning')",
                },
            },
            required: ["course_url"],
        },
    },
    {
        name: "enroll_course",
        description: "Enroll in a Coursera course. SAFETY: by default this returns a PREVIEW only and does NOT enroll you (enrollment may start a paid plan/free trial that later bills). You MUST pass confirm:true to actually enroll. Requires authentication via COURSERA_EMAIL and COURSERA_PASSWORD environment variables (or passed directly).",
        inputSchema: {
            type: "object",
            properties: {
                course_url: {
                    type: "string",
                    description: "Full URL of the course to enroll in",
                },
                confirm: {
                    type: "boolean",
                    description: "SAFETY GATE. Must be explicitly true to actually enroll. Defaults to false (preview only, no enrollment, no charge).",
                },
                email: {
                    type: "string",
                    description: "Coursera account email (optional if COURSERA_EMAIL env var is set)",
                },
                password: {
                    type: "string",
                    description: "Coursera account password (optional if COURSERA_PASSWORD env var is set)",
                },
            },
            required: ["course_url"],
        },
    },
    {
        name: "get_my_courses",
        description: "List all enrolled Coursera courses with progress and status. Requires authentication.",
        inputSchema: {
            type: "object",
            properties: {
                email: {
                    type: "string",
                    description: "Coursera account email (optional if COURSERA_EMAIL env var is set)",
                },
                password: {
                    type: "string",
                    description: "Coursera account password (optional if COURSERA_PASSWORD env var is set)",
                },
            },
            required: [],
        },
    },
    {
        name: "get_certificates",
        description: "View all earned Coursera certificates with titles, issuers, dates, and verification URLs. Requires authentication.",
        inputSchema: {
            type: "object",
            properties: {
                email: {
                    type: "string",
                    description: "Coursera account email (optional if COURSERA_EMAIL env var is set)",
                },
                password: {
                    type: "string",
                    description: "Coursera account password (optional if COURSERA_PASSWORD env var is set)",
                },
            },
            required: [],
        },
    },
];
// ─── Server Initialization ─────────────────────────────────────────────────────
const server = new index_js_1.Server({ name: "@striderlabs/mcp-coursera", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
        let result;
        switch (name) {
            case "search_courses":
                result = await searchCourses(args);
                break;
            case "get_course_details":
                result = await getCourseDetails(args);
                break;
            case "enroll_course":
                result = await enrollCourse(args);
                break;
            case "get_my_courses":
                result = await getMyCourses(args);
                break;
            case "get_certificates":
                result = await getCertificates(args);
                break;
            default:
                return {
                    content: [{ type: "text", text: `Unknown tool: ${name}` }],
                    isError: true,
                };
        }
        return { content: [{ type: "text", text: result }] };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            isError: true,
        };
    }
});
// ─── Entrypoint ────────────────────────────────────────────────────────────────
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    // Clean up browser on exit
    process.on("SIGINT", async () => {
        await closeBrowser();
        process.exit(0);
    });
    process.on("SIGTERM", async () => {
        await closeBrowser();
        process.exit(0);
    });
}
main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map