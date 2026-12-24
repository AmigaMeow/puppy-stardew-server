// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

namespace HostGuard.Core.Tests;

/// <summary>Marks a public static void method as a test.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class TestAttribute : Attribute
{
}

public static class Program
{
    public static int Main(string[] args)
    {
        var filter = args.Length > 0 ? args[0] : null;
        var tests = typeof(Program).Assembly.GetTypes()
            .SelectMany(t => t.GetMethods(BindingFlags.Public | BindingFlags.Static))
            .Where(m => m.GetCustomAttribute<TestAttribute>() != null)
            .OrderBy(m => m.DeclaringType!.Name, StringComparer.Ordinal)
            .ThenBy(m => m.Name, StringComparer.Ordinal)
            .ToList();
        int passed = 0;
        var failed = new List<string>();
        foreach (var m in tests)
        {
            var name = m.DeclaringType!.Name + "." + m.Name;
            if (filter != null && name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0)
            {
                continue;
            }
            try
            {
                m.Invoke(null, null);
                passed++;
                Console.WriteLine("PASS " + name);
            }
            catch (TargetInvocationException ex)
            {
                failed.Add(name);
                Console.WriteLine("FAIL " + name + ": " + (ex.InnerException?.ToString() ?? ex.ToString()));
            }
        }
        Console.WriteLine();
        Console.WriteLine($"{passed} passed, {failed.Count} failed");
        return failed.Count == 0 ? 0 : 1;
    }
}
