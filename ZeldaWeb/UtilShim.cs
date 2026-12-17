using System.Text;
using System.Text.RegularExpressions;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Web;

namespace Zelda
{
    // Slim replacement for Zelda's Util.cs: only the helpers the MCWS layer needs,
    // without the WinForms/Registry/Drawing dependencies of the original.
    public static class Util
    {
        public static string EncodeUriString(string exp)
        {
            try
            {
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < exp.Length;)
                {
                    bool isDouble = i < exp.Length - 1 && char.IsSurrogatePair(exp, i);
                    if (isDouble)
                        sb.Append(HttpUtility.HtmlEncode(exp.Substring(i, 2)));
                    else
                        sb.Append(exp[i]);
                    i = isDouble ? i + 2 : i + 1;
                }
                return Uri.EscapeDataString(sb.ToString());
            }
            catch (Exception ex)
            {
                Logger.Log(ex, "EncodeUriString");
            }
            return exp;
        }

        public static byte[] DecodeCESU8(byte[] text)
        {
            MemoryStream ms = new MemoryStream();
            for (int i = 0; i < text.Length;)
            {
                if (i < text.Length - 5 && text[i] == 0xED && text[i + 3] == 0xED && (text[i + 1] & 0xF0) == 0xA0 && (text[i + 2] & 0xC0) == 0x80 && (text[i + 4] & 0xF0) == 0xB0 && (text[i + 5] & 0xC0) == 0x80)
                {
                    uint high = (uint)(((text[i] & 0x0F) << 12) + ((text[i + 1] & 0x3F) << 6) + (text[i + 2] & 0x3F));
                    uint low = (uint)(((text[i + 3] & 0x0F) << 12) + ((text[i + 4] & 0x3F) << 6) + (text[i + 5] & 0x3F));
                    uint codepoint = 0x10000 + ((high & 0x03FF) << 10 | (low & 0x03FF));
                    var utf8bytes = Encoding.UTF8.GetBytes(char.ConvertFromUtf32((int)codepoint));
                    for (int j = 0; j < utf8bytes.Length; j++)
                        ms.WriteByte(utf8bytes[j]);
                    i += 5;
                }
                else
                {
                    ms.WriteByte(text[i]);
                }
                i++;
            }
            return ms.ToArray();
        }

        // --- ported verbatim from Zelda/Util/Util.cs (used by the MC field save/revert flow) ---

        public static bool isSameExpression(string expression1, string expression2)
        {
            expression1 = StripComments(expression1).Replace("\r\n", "\n");
            expression2 = StripComments(expression2).Replace("\r\n", "\n");

            if (expression1.Contains("1]") || expression2.Contains("1]"))
            {
                expression1 = Regex.Replace(expression1, @"\[(.+?),\s?1]", "[$1]");
                expression2 = Regex.Replace(expression2, @"\[(.+?),\s?1]", "[$1]");
            }

            return expression1.Trim() == expression2.Trim();
        }

        public static string StripComments(string expression)
        {
            expression = expression ?? "";
            if (expression.Contains("##"))
                return Regex.Replace(expression, @"^##.*$\r?\n?", "", RegexOptions.Multiline);
            return expression;
        }

        internal static T JsonDeserialize<T>(string json)
        {
            try
            {
                var options = new JsonSerializerOptions();
                options.Converters.Add(new JsonStringEnumConverter());
                return JsonSerializer.Deserialize<T>(json, options);
            }
            catch (Exception ex)
            {
                Logger.Log(ex, "JsonDeserialize");
            }
            return default(T);
        }
    }
}