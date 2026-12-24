// Copyright (c) 2026 Puppy Stardew Server Contributors. MIT License.
// HAND-WRITTEN COMPILE STUB. Not game, MonoGame, SMAPI or Harmony code: only the names and
// signatures HostGuard uses, written from public documentation, SMAPI's public source and
// JunimoServer's (MIT) call sites. Bodies never run. See ../README.md.
using System;

namespace Microsoft.Xna.Framework
{
    public struct Vector2
    {
        public float X;
        public float Y;
        public Vector2(float x, float y) { X = x; Y = y; }
        public static Vector2 operator *(Vector2 value, float scaleFactor) => throw null;
    }

    public struct Point : IEquatable<Point>
    {
        public int X;
        public int Y;
        public Point(int x, int y) { X = x; Y = y; }
        public bool Equals(Point other) => throw null;
        public override bool Equals(object obj) => throw null;
        public override int GetHashCode() => throw null;
        public static bool operator ==(Point a, Point b) => throw null;
        public static bool operator !=(Point a, Point b) => throw null;
    }
}

namespace Microsoft.Xna.Framework.Input
{
    public enum Keys
    {
        None = 0,
        Enter = 13,
        Escape = 27,
        Space = 32,
        N = 78,
        Y = 89,
    }
}
