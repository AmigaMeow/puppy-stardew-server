// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game code (nothing here comes from the game or a decompile):
// only the names and signatures HostGuard uses, written from SMAPI's public source, the
// Stardew Valley wiki and JunimoServer's (MIT) call sites. Bodies never run. Members marked
// "unconfirmed" are listed in ../README.md.
using Microsoft.Xna.Framework;

namespace Netcode
{
    // The real net fields also convert implicitly to their value; HostGuard always reads
    // .Value explicitly, so the stubs leave the implicit conversions out on purpose.
    public sealed class NetBool
    {
        public bool Value { get; set; }
    }

    public sealed class NetString
    {
        public string Value { get; set; }
    }

    public sealed class NetPosition
    {
        public Vector2 Value { get; set; }
        public void Set(Vector2 newValue) => throw null;
    }

    public sealed class NetRoot<T> where T : class
    {
        public T Value { get; set; }
    }
}
