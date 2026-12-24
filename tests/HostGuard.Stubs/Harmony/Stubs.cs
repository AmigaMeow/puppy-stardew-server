// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game, MonoGame, SMAPI or Harmony code: only the names and
// signatures HostGuard uses, written from public documentation, SMAPI's public source and
// JunimoServer's (MIT) call sites. Bodies never run. See ../README.md.
using System;
using System.Reflection;

namespace HarmonyLib
{
    public class Harmony
    {
        public Harmony(string id) => throw null;
        public MethodInfo Patch(MethodBase original, HarmonyMethod prefix = null, HarmonyMethod postfix = null,
            HarmonyMethod transpiler = null, HarmonyMethod finalizer = null) => throw null;
    }

    public class HarmonyMethod
    {
        public HarmonyMethod(Type methodType, string methodName, Type[] argumentTypes = null) => throw null;
    }

    public static class AccessTools
    {
        public static MethodInfo Method(Type type, string name, Type[] parameters = null, Type[] generics = null) => throw null;
    }
}
