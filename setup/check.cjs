// Kiểm tra máy đã đủ để chạy tool chưa. setup\prepare.cmd gọi trước mỗi lần chạy.
// Viết kiểu cũ (ES5, CommonJS) để Node rất cũ cũng chạy được và trả đúng mã thoát.
//
// Mã thoát:
//   0  = đủ, chạy được
//   10 = Node.js quá cũ (cần bản ghi ở "engines" trong package.json)
//   11 = thiếu thư viện, hoặc thư viện khác bản trong package-lock.json (cần npm install)
var fs = require("fs");
var path = require("path");

var ROOT = path.join(__dirname, "..");
var readJson = function (p) {
    return JSON.parse(fs.readFileSync(p, "utf8"));
};
var pkg = readJson(path.join(ROOT, "package.json"));

// 1. Bản Node.js. "engines": { "node": ">=20.18.1" }
var need = String((pkg.engines && pkg.engines.node) || "0").replace(/[^\d.]/g, "").split(".");
var have = process.versions.node.split(".");
for (var i = 0; i < 3; i++) {
    var a = Number(have[i]) || 0;
    var b = Number(need[i]) || 0;
    if (a > b) break;
    if (a < b) {
        console.log("Node.js " + process.versions.node + " quá cũ, cần " + need.join("."));
        process.exit(10);
    }
}

// 2. Thư viện: mọi gói trong package-lock.json phải có trong node_modules, đúng bản.
// npm install bị ngắt giữa chừng thì node_modules có nhưng thiếu gói, nên không chỉ xem có thư mục hay không.
// dir: đường dẫn tương đối từ thư mục tool, ví dụ "node_modules/zca-js".
function missing(dir, version) {
    var name = dir.slice(dir.lastIndexOf("node_modules/") + "node_modules/".length);
    var p = path.join(ROOT, dir, "package.json");
    if (!fs.existsSync(p)) return name + " chưa cài";
    if (version && readJson(p).version !== version) return name + " khác bản " + version;
    return "";
}

var lockPath = path.join(ROOT, "package-lock.json");
var lock = fs.existsSync(lockPath) ? readJson(lockPath) : null;
var problems = [];
if (lock && lock.packages) {
    Object.keys(lock.packages).forEach(function (dir) {
        var entry = lock.packages[dir];
        if (dir.indexOf("node_modules/") !== 0 || entry.dev || entry.optional || entry.devOptional || entry.link) return;
        var why = missing(dir, entry.version);
        if (why) problems.push(why);
    });
} else {
    Object.keys(pkg.dependencies || {}).forEach(function (name) {
        var why = missing("node_modules/" + name, "");
        if (why) problems.push(why);
    });
}
if (problems.length) {
    console.log("Thiếu thư viện: " + problems.slice(0, 5).join(", ") + (problems.length > 5 ? ", ..." : ""));
    process.exit(11);
}
process.exit(0);
