// 差分真值工具：用 Microsoft.SqlServer.Management.SqlParser（SSMS 智能感知同源，取自
// LegacySQL bin 的官方二进制）解析语料，dump 每「批」的表引用/CTE 名/错误数 → truth.json。
// 提取口径镜像 LegacySQL SqlTolerantScope.cs（SqlTableRefExpression/SqlCommonTableExpression/
// 容错 Descendants）。net472 + Framework csc（C# 5 语法——无插值字符串/无 ?.）。
// 用法：sqlparser-dump.exe <corpus.txt> <truth.json>

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using MsParser = Microsoft.SqlServer.Management.SqlParser.Parser;
using SqlDom = Microsoft.SqlServer.Management.SqlParser.SqlCodeDom;

class SqlParserDump
{
    static void Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string corpusFile = args.Length > 0 ? args[0] : "corpus.txt";
        string outFile = args.Length > 1 ? args[1] : "truth.json";
        List<Case> cases = ParseCorpus(corpusFile);
        var sb = new StringBuilder();
        sb.Append("[");
        bool first = true;
        foreach (Case c in cases)
        {
            if (!first) sb.Append(",");
            first = false;
            sb.Append("{\"id\":").Append(JStr(c.Id)).Append(",\"valid\":").Append(c.Valid ? "true" : "false");
            try
            {
                MsParser.ParseResult result = MsParser.Parser.Parse(c.Sql);
                int errCount = result.Errors == null ? 0 : result.Errors.Count();
                sb.Append(",\"errors\":").Append(errCount);
                if (result.Script != null)
                {
                    List<SqlDom.SqlCodeObject> all = Descendants(result.Script).ToList();
                    List<SqlDom.SqlCodeObject> batches = all.Where(IsBatch).ToList();
                    sb.Append(",\"batches\":[");
                    bool fb = true;
                    if (batches.Count == 0) DumpBatch(sb, result.Script, ref fb);
                    else foreach (SqlDom.SqlCodeObject b in batches) DumpBatch(sb, b, ref fb);
                    sb.Append("]");
                }
            }
            catch (Exception e)
            {
                sb.Append(",\"crash\":").Append(JStr(e.Message));
            }
            sb.Append("}");
        }
        sb.Append("]");
        File.WriteAllText(outFile, sb.ToString(), new UTF8Encoding(false));
        Console.WriteLine("dumped " + cases.Count + " cases -> " + outFile);
    }

    static bool IsBatch(SqlDom.SqlCodeObject n)
    {
        return n != null && n.GetType().Name == "SqlBatch";
    }

    static void DumpBatch(StringBuilder sb, SqlDom.SqlCodeObject batch, ref bool first)
    {
        if (!first) sb.Append(",");
        first = false;
        sb.Append("{\"tables\":[");
        bool ft = true;
        foreach (SqlDom.SqlTableRefExpression t in Descendants(batch).OfType<SqlDom.SqlTableRefExpression>())
        {
            List<string> parts = new List<string>();
            if (t.ObjectIdentifier != null)
            {
                foreach (SqlDom.SqlIdentifier id in Descendants(t.ObjectIdentifier).OfType<SqlDom.SqlIdentifier>())
                {
                    string v = id.Value == null ? null : id.Value.ToString();
                    if (!string.IsNullOrEmpty(v)) parts.Add(v);
                }
            }
            if (parts.Count == 0) continue;
            if (!ft) sb.Append(",");
            ft = false;
            string name = parts[parts.Count - 1];
            string schema = parts.Count >= 2 ? parts[parts.Count - 2] : null;
            string db = parts.Count >= 3 ? parts[parts.Count - 3] : null;
            string alias = t.Alias == null ? null : t.Alias.ToString();
            sb.Append("{")
              .Append(JKV("db", db)).Append(",")
              .Append(JKV("schema", schema)).Append(",")
              .Append(JKV("name", name)).Append(",")
              .Append(JKV("alias", string.IsNullOrEmpty(alias) ? null : alias))
              .Append("}");
        }
        sb.Append("],\"ctes\":[");
        bool fc = true;
        foreach (SqlDom.SqlCommonTableExpression cte in Descendants(batch).OfType<SqlDom.SqlCommonTableExpression>())
        {
            object v = cte.Name;
            string name = v == null ? null : v.ToString();
            if (string.IsNullOrEmpty(name)) continue;
            if (!fc) sb.Append(",");
            fc = false;
            sb.Append(JStr(name));
        }
        sb.Append("]}");
    }

    // LegacySQL 同款容错遍历：单节点 Children 枚举异常只跳过该子树
    static IEnumerable<SqlDom.SqlCodeObject> Descendants(SqlDom.SqlCodeObject root)
    {
        yield return root;
        List<SqlDom.SqlCodeObject> children = null;
        try { children = root.Children == null ? null : root.Children.ToList(); }
        catch { }
        if (children == null) yield break;
        foreach (SqlDom.SqlCodeObject c in children)
            foreach (SqlDom.SqlCodeObject d in Descendants(c))
                yield return d;
    }

    class Case
    {
        public string Id;
        public bool Valid;
        public string Sql;
    }

    // 语料格式：### id=xxx valid=0|1 换行 + SQL 正文（到下一个 ###）
    static List<Case> ParseCorpus(string path)
    {
        List<Case> cases = new List<Case>();
        string[] lines = File.ReadAllLines(path, Encoding.UTF8);
        Case cur = null;
        var body = new StringBuilder();
        foreach (string line in lines)
        {
            if (line.StartsWith("### "))
            {
                if (cur != null) { cur.Sql = body.ToString().TrimEnd('\n', '\r'); cases.Add(cur); }
                cur = new Case();
                body = new StringBuilder();
                string header = line.Substring(4);
                foreach (string tok in header.Split(' '))
                {
                    if (tok.StartsWith("id=")) cur.Id = tok.Substring(3);
                    else if (tok == "valid=1") cur.Valid = true;
                    else if (tok == "valid=0") cur.Valid = false;
                }
                if (cur.Id == null) cur.Id = header;
            }
            else if (cur != null)
            {
                body.Append(line).Append('\n');
            }
        }
        if (cur != null) { cur.Sql = body.ToString().TrimEnd('\n', '\r'); cases.Add(cur); }
        return cases;
    }

    static string JKV(string k, string v)
    {
        return JStr(k) + ":" + (v == null ? "null" : JStr(v));
    }

    static string JStr(string s)
    {
        if (s == null) return "null";
        var sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append("\"").ToString();
    }
}
