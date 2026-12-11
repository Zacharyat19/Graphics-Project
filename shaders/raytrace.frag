#version 330 core

// Ray tracer. Runs once per pixel:
// 1. Build a ray for this pixel from the camera
// 2. Clip the ray to a bounding sphere (the scene only exists inside it)
// 3. Trace the ray to the surface with the selected method: Harnack tracing
//    (paper Algorithm 1 for f = F_STAR, Algorithm 2 for the polygons) or fixed-step marching (baseline)
// 4. Shade the hit using the normal (gradient of f) and a fixed light
// The scene f is chosen with the number keys: 1-3 are spherical harmonics, 4-8 are solid angles of polygons

in vec2 uv;
out vec4 fragColor;

uniform mat4 uInvViewProj; // Inverse of projection * view, from main.cpp
uniform float uEta;        // Fixed step size, changed with Up/Down arrows
uniform int uMethod;       // Which tracer to use: one of METHOD_* below (M key)
uniform int uScene;        // Scene to render: 1-3 spherical harmonics, 4-8 polygons (number keys)
uniform vec3 uPoly[16];    // Corners of the current polygon (scenes 4-8), up to 16
uniform int uPolyCount;    // How many corners of uPoly are used
uniform vec3 uPolyCenter;  // Average corner of the current polygon (fan center for solidAngle)
uniform vec3 uBound;       // Center of the bounding sphere rays are clipped to
uniform float uRadius;     // Radius of the bounding sphere
uniform int uDisplayMode;  // Which view to draw: one of DISPLAY_* below (N, H keys)

// Edges of the current polygon for R(x), precomputed in main.cpp
uniform vec3 uPolyEdge[16];             // uPoly[i + 1] - uPoly[i], wrapping to the first corner
uniform float uPolyEdgeInvLengthSq[16]; // 1 / |uPolyEdge[i]|^2

// Tracers selected by uMethod (values must match Method in main.cpp)
const int METHOD_HARNACK = 0;
const int METHOD_FIXED = 1;         // Original fixed-step marching
const int METHOD_FIXED_WRAPPED = 2; // Wraparound-aware fixed-step marching

// Views selected by uDisplayMode (values must match DisplayMode in main.cpp)
const int DISPLAY_SHADED = 0;
const int DISPLAY_NORMALS = 1;
const int DISPLAY_HEATMAP = 2;
const int DISPLAY_STEP_COUNT = 3;

// Scenes
const int FIRST_POLYGON_SCENE = 4;
const float HARMONIC_BALL_RADIUS = 1.25; // Spherical harmonics: c() is valid inside the ball of this radius
const float PI = 3.14159265;
const float PERIOD = 4.0 * PI;           // Solid angle repeats every 4pi (2pi * omega, with omega = 2)
const float PHI = 2.0 * PI;              // Target level: the surface is where the solid angle is 2pi (mod 4pi)
const float MIN_LENGTH = 1e-7;           // Solid angle gradient: avoid division by zero and singularities

// Step cap for every method
const int MAX_STEPS = 8192;

// Harnack tracing
const float F_STAR = 0.0;    // Target level for scenes 1-3: render the surface f = F_STAR
const float EPSILON = 0.001; // Stopping tolerance (about the distance to the surface or wire), also used for wrapped hits

// Fixed-step marching
const int BISECTION_STEPS = 8;
const int WRAPPED_BISECTION_STEPS = 16;
const float ZERO_RESIDUAL = 1e-6;    // Wrapped: a sample this close to the target level is a candidate hit
const float MAX_HIT_RESIDUAL = 0.05; // Wrapped: largest angular difference accepted for a hit
const float MIN_HIT_GRADIENT = 1e-6; // Wrapped: reject invalid/nearly zero gradients

// Heatmap
const float LEGEND_WIDTH = 0.03; // Legend width (fraction of the screen width)

int stepCount = 0; // Iterations for this pixel's ray

bool isPolygonScene()
{
    return uScene >= FIRST_POLYGON_SCENE;
}

// Signed solid angle of the polygon uPoly seen from x (paper Eq. 10)
// The polygon is split into a fan of triangles (p_i, p_i+1, z) around the average corner z (uPolyCenter),
// and the triangles' solid angles are summed. The third vector is called d because c() is the Harnack bound
float solidAngle(vec3 x)
{
    vec3 d = uPolyCenter - x;
    float ld = length(d);

    vec3 a = uPoly[0] - x;
    float la = length(a);

    float omega = 0.0;
    for (int i = 0; i < uPolyCount; i++)
    {
        vec3 b = uPoly[(i + 1) % uPolyCount] - x; // Next corner, wrapping to the first
        float lb = length(b);

        // Two-argument atan is atan2 (keeps the angle's quadrant)
        omega += 2.0 * atan(dot(a, cross(b, d)), la * lb * ld + dot(a, b) * ld + dot(b, d) * la + dot(a, d) * lb);

        // This b is the next triangle's a
        a = b;
        la = lb;
    }

    return omega;
}

// Solid angle modulo 4pi in (-2pi, 2pi] with one atan2 instead of one per triangle (following the authors' implementation)
// Each triangle's atan2 arguments are multiplied together as complex numbers (which adds their angles)
float solidAngleMod(vec3 x)
{
    vec3 d = uPolyCenter - x;
    float ld = length(d);

    vec3 a = uPoly[0] - x;
    float la = length(a);

    // x is real, y is imaginary
    vec2 product = vec2(1.0, 0.0);

    for (int i = 0; i < uPolyCount; i++)
    {
        vec3 b = uPoly[(i + 1) % uPolyCount] - x; // Next corner, wrapping to the first
        float lb = length(b);

        // Prevent overflow/underflow by normalizing after each multiplication
        vec2 z = vec2(la * lb * ld + dot(a, b) * ld + dot(b, d) * la + dot(a, d) * lb, dot(a, cross(b, d)));
        product = vec2(product.x * z.x - product.y * z.y, product.x * z.y + product.y * z.x);
        product *= inversesqrt(dot(product, product));

        // This b is the next triangle's a
        a = b;
        la = lb;
    }

    return 2.0 * atan(product.y, product.x);
}

// Gradient of the solid angle (paper Eq. 11, Biot-Savart)
// Exact, unlike finite differences, which break at the 4pi jumps of the solid angle
vec3 solidAngleGrad(vec3 x)
{
    vec3 grad = vec3(0.0);
    for (int i = 0; i < uPolyCount; i++)
    {
        vec3 g0 = uPoly[i] - x;                    // g_i
        vec3 g1 = uPoly[(i + 1) % uPolyCount] - x; // g_i+1, wrapping to the first corner
        float l0 = length(g0);
        float l1 = length(g1);
        if (l0 < MIN_LENGTH || l1 < MIN_LENGTH) { continue; } // Avoid division by zero

        vec3 a = g0 / l0;
        vec3 b = g1 / l1;
        vec3 n = cross(a, b);
        float denom = 1.0 + dot(a, b);
        if (denom < MIN_LENGTH) { continue; } // Avoid singularities

        grad += (1.0 / l0 + 1.0 / l1) * n / denom;
    }

    return grad;
}

// The scene function. Scenes 1-3 are spherical harmonics from the paper and its supplement (Section 1),
// without their normalization constants (scaling f doesn't change where f = 0). All three are harmonic
// 1: y(x^2 - z^2) (Eq. 8). Level 0 is three planes through the origin: y = 0, x = z and x = -z
// 2: Y_3^0 = z(2z^2 - 3x^2 - 3y^2). Level 0 is the plane z = 0 and a cone
// 3: Y_4^0 = 35z^4 - 30z^2 r^2 + 3r^4. Level 0 is two nested cones
// 4-8: Solid angle of the current polygon. The surface is its 2pi level set
// Update gradF when changing a scene
float f(vec3 x)
{
    if (uScene == 1) { return x.x * x.x * x.y - x.y * x.z * x.z; }
    if (uScene == 2) { return x.z * (2.0 * x.z * x.z - 3.0 * x.x * x.x - 3.0 * x.y * x.y); }
    if (uScene == 3)
    {
        float r2 = dot(x, x); // r^2 = x^2 + y^2 + z^2
        return 35.0 * x.z * x.z * x.z * x.z - 30.0 * x.z * x.z * r2 + 3.0 * r2 * r2;
    }

    return solidAngle(x);
}

// Exact gradient of f, used for the Harnack stopping test and the shading normal
// Spherical harmonics: derivatives of the polynomials in f. Polygons: the Biot-Savart gradient
vec3 gradF(vec3 x)
{
    if (uScene == 1) { return vec3(2.0 * x.x * x.y, x.x * x.x - x.z * x.z, -2.0 * x.y * x.z); }
    if (uScene == 2)
    {
        return vec3(-6.0 * x.x * x.z, -6.0 * x.y * x.z, 6.0 * x.z * x.z - 3.0 * x.x * x.x - 3.0 * x.y * x.y);
    }
    if (uScene == 3)
    {
        float r2 = dot(x, x); // r^2 = x^2 + y^2 + z^2
        float z2 = x.z * x.z;
        return vec3(12.0 * x.x * r2 - 60.0 * x.x * z2,
                    12.0 * x.y * r2 - 60.0 * x.y * z2,
                    80.0 * x.z * z2 - 48.0 * x.z * r2);
    }

    return solidAngleGrad(x);
}

// Distance from x to the line segment from p along e (for R(x) on polygons)
// invLengthSq is 1 / |e|^2, precomputed in main.cpp like e
float segmentDistance(vec3 x, vec3 p, vec3 e, float invLengthSq)
{
    float s = clamp(dot(x - p, e) * invLengthSq, 0.0, 1.0); // Closest point's position along the segment, 0 to 1
    return length(x - (p + s * e));
}

// Harnack bound radius: how far from x the function is guaranteed harmonic with lower bound c()
// Polygons: the distance to the loop (the solid angle is harmonic everywhere except on the loop)
// Spherical harmonics: c() is valid inside the ball of radius 1.25, so a ball of radius R(x) around x
// stays inside it
float R(vec3 x)
{
    if (isPolygonScene())
    {
        float dist = segmentDistance(x, uPoly[0], uPolyEdge[0], uPolyEdgeInvLengthSq[0]);
        for (int i = 1; i < uPolyCount; i++)
        {
            dist = min(dist, segmentDistance(x, uPoly[i], uPolyEdge[i], uPolyEdgeInvLengthSq[i]));
        }

        return dist;
    }

    return HARMONIC_BALL_RADIUS - length(x);
}

// Harnack lower bound on f
// Spherical harmonics: the minimum of f over the ball of radius 1.25. Each f is homogeneous,
// so this is its minimum over the unit ball times 1.25^degree
float c()
{
    if (uScene == 1) { return -0.7518; } // -(2 / (3 * sqrt(3))) * 1.25^3
    if (uScene == 2) { return -3.9063; } // -2 * 1.25^3
    if (uScene == 3) { return -8.3705; } // -(24 / 7) * 1.25^4

    return -4.0 * PI; // Polygons
}

// Safe step size from Harnack's inequality (won't cross the given level)
float harnackStep(float fx, float level, float radius)
{
    float a = (fx - c()) / (level - c());
    return 0.5 * radius * abs(a + 2.0 - sqrt(a * a + 8.0 * a));
}

// Stopping test: levelDistance / |gradF| estimates the distance to the surface (if it's under EPSILON)
// Harnack also bounds the gradient, |gradF| <= 3 (f - c) / R, so gradF is only computed when a hit is possible
// Only used for the polygons (gradF loops over every edge). On scenes 1-3 the exact gradient is cheaper than this check
bool isHit(vec3 x, float fx, float levelDistance, float radius)
{
    if (levelDistance > EPSILON * 3.0 * (fx - c()) / radius) { return false; }

    return levelDistance <= EPSILON * length(gradF(x));
}

// Harnack tracing (paper Algorithm 1)
// Steps by the largest distance that is guaranteed not to cross the level set f = F_STAR, so it never skips the surface
// Returns the hit distance t, or -1.0 if the ray misses
float harnackTrace(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;

    for (int i = 0; i < MAX_STEPS; i++)
    {
        stepCount++;
        if (t > tMax) { break; } // Left the bounding sphere without hitting the surface

        vec3 x = origin + t * dir;
        float fx = f(x);

        // Hit: |f - F_STAR| / |gradF| estimates the distance to the surface
        if (abs(fx - F_STAR) <= EPSILON * length(gradF(x))) { return t; }

        t = t + harnackStep(fx, F_STAR, R(x));
    }

    return -1.0;
}

// Harnack tracing for angle-valued functions (paper Algorithm 2)
// The surface is every level PHI + k * PERIOD, so each step stays safe from both the nearest level below f and the nearest level above it
// A ray that reaches the polygon (the wire) is a hit since every level set meets there
// Returns the hit distance t, or -1.0 if the ray misses
float harnackTraceAngle(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;

    for (int i = 0; i < MAX_STEPS; i++)
    {
        stepCount++;
        if (t > tMax) { break; } // Left the sphere without hitting the surface

        vec3 x = origin + t * dir;
        float radius = R(x);

        // Reached the wire (every level set meets here)
        if (radius < EPSILON) { return t; }

        float fx = solidAngleMod(x);

        // The nearest target levels below and above f
        float k = (fx - PHI) / PERIOD;
        float fMinus = PERIOD * floor(k) + PHI;
        float fPlus = PERIOD * ceil(k) + PHI;

        // Hit: close enough to either level
        if (isHit(x, fx, min(fx - fMinus, fPlus - fx), radius)) { return t; }

        // Safe step toward each level, and take the smaller
        t = t + min(harnackStep(fx, fMinus, radius), harnackStep(fx, fPlus, radius));
    }

    return -1.0;
}

// Which side of the target level(s) the value fx is on, for fixed-step marching
// The ray has crossed the surface when this changes between two samples
// Spherical harmonics: 1 at or above F_STAR, 0 below
// Polygons: the number of the band between two neighboring levels PHI + k * PERIOD
// The solid angle's 4pi jumps (across the fan of triangles in solidAngle) also change the band, so fixed-step
// marching finds false surfaces along them. This is a known weakness of naive marching on angle-valued functions,
// which Algorithm 2 avoids
float band(float fx)
{
    if (isPolygonScene()) { return floor((fx - PHI) / PERIOD); }

    return (fx >= F_STAR) ? 1.0 : 0.0;
}

// Bisection: halve the gap BISECTION_STEPS times, keeping the half where the band changes
float bisectBand(vec3 origin, vec3 dir, float tBefore, float tAfter, float bandBefore)
{
    for (int i = 0; i < BISECTION_STEPS; i++)
    {
        float mid = (tBefore + tAfter) * 0.5;

        // Same band as before: the crossing is after mid
        if (band(f(origin + mid * dir)) == bandBefore)
        {
            tBefore = mid;
        }
        // Band changed: the crossing is before mid
        else
        {
            tAfter = mid;
        }
    }

    return tAfter;
}

// Fixed-step ray marching (baseline)
// Steps uEta at a time until the ray crosses a target level (band() changes), then refines the hit with bisection.
// Can skip thin features when uEta is large. Returns the hit distance t, or -1.0 if the ray misses
float marchFixed(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;
    float prev = band(f(origin + t * dir));

    for (int i = 0; i < MAX_STEPS; i++)
    {
        stepCount++;
        t = t + uEta;
        if (t > tMax) { return -1.0; } // Left the bounding sphere without crossing the surface

        float cur = band(f(origin + t * dir));

        // Crossed a target level between the last two samples (last step before the crossing, first step after)
        if (cur != prev) { return bisectBand(origin, dir, t - uEta, t, prev); }

        prev = cur;
    }

    return -1.0;
}

// Signed angular difference between the current solid angle and the target level PHI,
// wrapped into [-2pi, 2pi) to handle angular discontinuities
float wrappedResidual(float fx)
{
    return mod(fx - PHI + 0.5 * PERIOD, PERIOD) - 0.5 * PERIOD;
}

// Verify a candidate intersection is close to the target solid angle level set
bool isValidPolygonHit(vec3 p)
{
    float residual = abs(wrappedResidual(f(p)));
    float gradientLength = length(gradF(p));
    if (isnan(gradientLength) || isinf(gradientLength) || gradientLength < MIN_HIT_GRADIENT) { return false; }

    float estimatedDistance = residual / gradientLength;
    return residual < MAX_HIT_RESIDUAL && estimatedDistance < EPSILON;
}

// Refine the intersection: halve the gap WRAPPED_BISECTION_STEPS times, keeping the half where the sign changes
float bisectWrapped(vec3 origin, vec3 dir, float lo, float hi, float left)
{
    for (int i = 0; i < WRAPPED_BISECTION_STEPS; i++)
    {
        float mid = 0.5 * (lo + hi);
        float value = wrappedResidual(f(origin + mid * dir));
        if ((value < 0.0) == (left < 0.0))
        {
            lo = mid;
            left = value;
        }
        else
        {
            hi = mid;
        }
    }

    return 0.5 * (lo + hi);
}

// Fixed-step ray marching with angular wraparound handling
// Reduces false intersections caused by the 4pi discontinuity of solid angle functions
float marchFixedWrapped(vec3 origin, vec3 dir, float tMin, float tMax)
{
    if (tMax <= tMin) { return -1.0; }

    float t = tMin;
    float prev = wrappedResidual(f(origin + t * dir));

    // Advance along the ray using fixed step size
    for (int i = 0; i < MAX_STEPS; i++)
    {
        stepCount++;
        float tBefore = t;
        t = min(t + uEta, tMax);
        if (t <= tBefore) { break; }

        vec3 p = origin + t * dir;
        float cur = wrappedResidual(f(p));
        if (abs(cur) < ZERO_RESIDUAL && isValidPolygonHit(p)) { return t; }

        bool signChanged = (prev < 0.0 && cur > 0.0) || (prev > 0.0 && cur < 0.0);
        bool continuousCrossing = abs(cur - prev) < 0.5 * PERIOD;
        if (signChanged && continuousCrossing)
        {
            float hit = bisectWrapped(origin, dir, tBefore, t, prev);
            if (isValidPolygonHit(origin + hit * dir)) { return hit; } // Return hit only if it passes validation
        }

        prev = cur;
    }

    return -1.0;
}

// Viridis colors (#440154, #3b528b, #21918c, #5ec962, #fde725)
vec3 heatmapColor(float x)
{
    const vec3 color0 = vec3(0.267, 0.004, 0.329);
    const vec3 color1 = vec3(0.231, 0.322, 0.545);
    const vec3 color2 = vec3(0.129, 0.569, 0.549);
    const vec3 color3 = vec3(0.369, 0.788, 0.384);
    const vec3 color4 = vec3(0.992, 0.906, 0.145);

    x = clamp(x, 0.0, 1.0) * 4.0;

    if (x < 1.0) { return mix(color0, color1, x); }
    if (x < 2.0) { return mix(color1, color2, x - 1.0); }
    if (x < 3.0) { return mix(color2, color3, x - 2.0); }

    return mix(color3, color4, x - 3.0);
}

// Map steps to heatmap value (log scale, 0 = no steps, 1 = MAX_STEPS)
float heatmapValue(float steps)
{
    return log(1.0 + steps) / log(1.0 + float(MAX_STEPS));
}

// Legend strip (ticks at 1, 10, 100 and 1000 steps)
vec3 heatmapLegend(float y, float pixelHeight)
{
    for (int k = 0; k < 4; k++)
    {
        if (abs(y - heatmapValue(pow(10.0, float(k)))) < pixelHeight) { return vec3(1.0); }
    }

    return heatmapColor(y);
}

// Ray for this pixel: unproject the pixel at the near plane (z = -1) and far plane (z = 1) of NDC, then divide by w
void cameraRay(out vec3 origin, out vec3 dir)
{
    vec4 near = uInvViewProj * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);

    origin = near.xyz / near.w;
    dir = normalize(far.xyz / far.w - origin);
}

// Clip the ray to the bounding sphere (center uBound, radius uRadius): the unit ball for the spherical harmonics,
// or a sphere around the polygon's corners. Returns false if the ray misses the sphere
// A point origin + t * dir is on the sphere when t^2 + 2 * b * t + cc = 0, with oc = origin - uBound,
// b = dot(oc, dir) and cc = dot(oc, oc) - uRadius^2 (named cc because c() is the Harnack bound)
bool clipToBounds(vec3 origin, vec3 dir, out float tMin, out float tMax)
{
    tMin = 0.0;
    tMax = 0.0;

    vec3 oc = origin - uBound; // Ray origin relative to the sphere's center
    float b = dot(oc, dir);
    float cc = dot(oc, oc) - uRadius * uRadius;
    float disc = b * b - cc; // Negative: no real roots
    if (disc < 0.0) { return false; }

    tMin = -b - sqrt(disc); // Where the ray enters the sphere
    tMax = -b + sqrt(disc); // Where the ray leaves the sphere

    // Camera is inside the sphere: start at the camera
    if (tMin < 0.0) { tMin = 0.0; }

    return true;
}

// Trace the ray with the selected method. Returns the hit distance t, or -1.0 if the ray misses
float trace(vec3 origin, vec3 dir, float tMin, float tMax)
{
    if (uMethod == METHOD_HARNACK)
    {
        if (isPolygonScene()) { return harnackTraceAngle(origin, dir, tMin, tMax); } // Polygons: Algorithm 2

        return harnackTrace(origin, dir, tMin, tMax); // Spherical harmonics: Algorithm 1
    }

    // Polygon solid angle: angular wraparound intersection
    if (uMethod == METHOD_FIXED_WRAPPED && isPolygonScene()) { return marchFixedWrapped(origin, dir, tMin, tMax); }

    // Original fixed-step ray marching (also METHOD_FIXED_WRAPPED on scenes 1-3)
    return marchFixed(origin, dir, tMin, tMax);
}

// Ambient + diffuse
vec3 shade(vec3 p, vec3 dir)
{
    vec3 n = normalize(gradF(p)); // Surface normal

    // Visualize original surface normal in RGB
    if (uDisplayMode == DISPLAY_NORMALS) { return n * 0.5 + 0.5; }

    // Two-sided lighting: flip the normal to face the camera
    if (dot(n, dir) > 0.0) { n = -n; }

    vec3 l = normalize(vec3(1.0, 1.0, 1.0));
    float d = max(dot(n, l), 0.0);

    return vec3(0.3 + 0.7 * d);
}

void main()
{
    // Heatmap legend (drawn on right screen edge)
    float pixelHeight = fwidth(uv.y);
    if (uDisplayMode == DISPLAY_HEATMAP && uv.x > 1.0 - LEGEND_WIDTH)
    {
        fragColor = vec4(heatmapLegend(uv.y, pixelHeight), 1.0);
        return;
    }

    vec3 origin;
    vec3 dir;
    cameraRay(origin, dir);

    // Ray misses the sphere entirely: background
    float tMin;
    float tMax;
    if (!clipToBounds(origin, dir, tMin, tMax))
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    float t = trace(origin, dir, tMin, tMax);

    // Benchmark readback (steps, hit, traced)
    if (uDisplayMode == DISPLAY_STEP_COUNT)
    {
        fragColor = vec4(float(stepCount), t >= 0.0 ? 1.0 : 0.0, 1.0, 1.0);
        return;
    }

    // stepCount heatmap
    if (uDisplayMode == DISPLAY_HEATMAP)
    {
        fragColor = vec4(heatmapColor(heatmapValue(float(stepCount))), 1.0);
        return;
    }

    // Ray crossed the bounding sphere without hitting the surface: background
    if (t < 0.0)
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    vec3 p = origin + t * dir; // Hit point
    fragColor = vec4(shade(p, dir), 1.0);
}
