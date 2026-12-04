#include <glad/gl.h>
#include <GLFW/glfw3.h>

#include "camera.h"
#include "shader.h"

#include <glm/glm.hpp>
#include <glm/gtc/type_ptr.hpp>

#include <cmath>
#include <cstdio>
#include <cstdlib>

static GLFWwindow *window;
static Camera camera; // orbit camera around the origin

static ShaderProgram *raytrace_shader = nullptr; // quad.vert + raytrace.frag
static GLuint quad_vao = 0;                      // empty VAO used to draw the full-screen quad

static glm::vec2 mouse_pos;       // last mouse position, in window pixels
static bool needs_repaint = true; // redraw only when something changes

static float eta = 0.01f; // fixed-step marching step size (Up/Down arrows), sent as uEta
static int method = 0;    // 0 = Harnack tracing, 1 = fixed-step marching (M key), sent as uMethod
static int scene = 1;     // spherical harmonic: 1, 2 or 3 (number keys), sent as uScene

// State for Ctrl + left-drag panning: where the camera was when the drag started
struct PanInfo
{
	bool enabled;
	glm::vec3 target;
	glm::vec3 right, up;
	glm::vec2 mouse_down_pos;
};

static PanInfo pan_info = { false, glm::vec3(0.0f), glm::vec3(0.0f), glm::vec3(0.0f), glm::vec2(0.0f) };

static void create_window_and_context();
static void load_shaders();
static void display();

static void on_resize(GLFWwindow *window, int width, int height);
static void on_key(GLFWwindow *window, int key, int scancode, int action, int mods);
static void on_mouse_button(GLFWwindow *window, int button, int action, int mods);
static void on_mouse_motion(GLFWwindow *window, double xpos, double ypos);
static void on_scroll(GLFWwindow *window, double xoffset, double yoffset);

int main()
{
	if (!glfwInit())
	{
		printf("glfwInit failed\n");
		return 1;
	}

	create_window_and_context();
	load_shaders();

	// Core profile needs a VAO bound to draw, even with no vertex attributes.
	// The quad's corners are generated in quad.vert from gl_VertexID.
	glGenVertexArrays(1, &quad_vao);

	// Input callbacks
	glfwSetFramebufferSizeCallback(window, on_resize);
	glfwSetKeyCallback(window, on_key);
	glfwSetMouseButtonCallback(window, on_mouse_button);
	glfwSetCursorPosCallback(window, on_mouse_motion);
	glfwSetScrollCallback(window, on_scroll);

	camera.reset();

	int width, height;
	glfwGetFramebufferSize(window, &width, &height);
	camera.set_size(width, height);

	glfwShowWindow(window);

	// Main loop: sleep until there is input, and redraw only when needed
	while (!glfwWindowShouldClose(window))
	{
		if (needs_repaint)
			display();
		glfwWaitEvents();
	}

	glDeleteVertexArrays(1, &quad_vao);
	delete raytrace_shader;
	glfwTerminate();
	return 0;
}

// Opens an 800x600 window with an OpenGL 3.3 core context and loads the
// OpenGL functions with GLAD.
static void create_window_and_context()
{
	glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
	glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
	glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
	glfwWindowHint(GLFW_OPENGL_FORWARD_COMPAT, GLFW_TRUE); // required on macOS
	glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);            // shown once setup is done

	window = glfwCreateWindow(800, 600, "Ray Tracing Harmonic Functions", nullptr, nullptr);
	if (!window)
	{
		const char *desc;
		glfwGetError(&desc);
		printf("Failed to create an OpenGL 3.3 window (%s).\n", desc);
		exit(1);
	}

	glfwMakeContextCurrent(window);
	if (!gladLoadGL((GLADloadfunc)glfwGetProcAddress))
	{
		printf("Failed to load OpenGL functions.\n");
		exit(1);
	}

	glfwSwapInterval(1); // vsync

	printf("OpenGL Renderer: %s\n", glGetString(GL_RENDERER));
	printf("OpenGL Version: %s\n", glGetString(GL_VERSION));
	printf("GLSL Version: %s\n", glGetString(GL_SHADING_LANGUAGE_VERSION));
}

// Compiles and links the ray tracing shader. The shader files are embedded in
// the executable at build time (see RESOURCES in CMakeLists.txt), so compile
// errors print in the terminal when the program starts.
static void load_shaders()
{
	raytrace_shader = new ShaderProgram();
	raytrace_shader->compile_and_attach(GL_VERTEX_SHADER, "shaders/quad.vert");
	raytrace_shader->compile_and_attach(GL_FRAGMENT_SHADER, "shaders/raytrace.frag");
	raytrace_shader->link();
}

// Marks the window to be redrawn on the next pass of the main loop
static void repaint()
{
	needs_repaint = true;
}

// Draws one frame: sends the camera and settings to the shader, then draws a
// quad covering the whole window so the fragment shader runs once per pixel.
static void display()
{
	needs_repaint = false;

	glViewport(0, 0, camera.width(), camera.height());
	glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
	glClear(GL_COLOR_BUFFER_BIT);

	raytrace_shader->use();

	// Uniforms must be set after use(). The names must match the uniforms in raytrace.frag.

	// Inverse view-projection matrix: lets the shader turn each pixel's screen
	// position back into a 3D ray (screen -> world).
	glm::mat4 inv_view_proj = glm::inverse(camera.projection() * camera.view());
	glUniformMatrix4fv(glGetUniformLocation(raytrace_shader->id(), "uInvViewProj"), 1, GL_FALSE, glm::value_ptr(inv_view_proj));

	glUniform1f(glGetUniformLocation(raytrace_shader->id(), "uEta"), eta);       // fixed-step size
	glUniform1i(glGetUniformLocation(raytrace_shader->id(), "uMethod"), method); // which tracer to use
	glUniform1i(glGetUniformLocation(raytrace_shader->id(), "uScene"), scene);   // which function to render

	// Full-screen quad: 4 vertices as a triangle strip (2 triangles)
	glBindVertexArray(quad_vao);
	glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
	raytrace_shader->done();

	glfwSwapBuffers(window);
}

// Window resized: update the camera's aspect ratio and redraw
static void on_resize(GLFWwindow *window, int width, int height)
{
	camera.set_size(width, height);
	repaint();
}

// Keyboard controls (see README for the full list)
static void on_key(GLFWwindow *window, int key, int scancode, int action, int mods)
{
	// React once per key press, not while the key is held
	if (action != GLFW_PRESS)
		return;

	switch (key)
	{
	default:
		break;
	case GLFW_KEY_ESCAPE: // quit
		glfwSetWindowShouldClose(window, GLFW_TRUE);
		break;
	case GLFW_KEY_R: // reset the camera
		camera.reset();
		repaint();
		break;
	case GLFW_KEY_P: // switch between perspective and orthographic
		camera.set_type(camera.type() == Camera::ORTHOGRAPHIC ? Camera::PERSPECTIVE : Camera::ORTHOGRAPHIC);
		repaint();
		break;
	case GLFW_KEY_M: // switch between Harnack tracing and fixed-step marching
		if (method == 0)
		{
			method = 1;
		}
		else
		{
			method = 0;
		}
		repaint();
		break;
	case GLFW_KEY_UP: // double eta (faster, but rays can skip thin surfaces)
		if (eta < 0.5f)
		{
			eta = eta * 2.0f;
			repaint();
		}
		break;
	case GLFW_KEY_DOWN: // halve eta (slower, more accurate)
		if (eta > 0.002f)
		{
			eta = eta / 2.0f;
			repaint();
		}
		break;
	case GLFW_KEY_1: // scene 1: y(x^2 - z^2), three planes
		scene = 1;
		repaint();
		break;
	case GLFW_KEY_2: // scene 2: Y_3^0, a plane and a cone
		scene = 2;
		repaint();
		break;
	case GLFW_KEY_3: // scene 3: Y_4^0, two nested cones
		scene = 3;
		repaint();
		break;
	}
}

// Ctrl + left-click starts panning; releasing the button stops it
static void on_mouse_button(GLFWwindow *window, int button, int action, int mods)
{
	if (button != GLFW_MOUSE_BUTTON_1)
		return;

	if (action == GLFW_PRESS && (mods & GLFW_MOD_CONTROL))
	{
		pan_info.enabled = true;
		pan_info.target = camera.target();
		pan_info.right = camera.right();
		pan_info.up = camera.up();
		pan_info.mouse_down_pos = mouse_pos;
	}
	else if (action == GLFW_RELEASE)
	{
		pan_info.enabled = false;
	}
}

// Mouse moved: pan if Ctrl-dragging, otherwise rotate (trackball) while the left button is down
static void on_mouse_motion(GLFWwindow *window, double xpos, double ypos)
{
	const glm::vec2 new_pos(static_cast<float>(xpos), static_cast<float>(ypos));
	const glm::vec2 old_pos = mouse_pos;
	mouse_pos = new_pos;

	if (pan_info.enabled)
	{
		// Window size, not framebuffer size, because mouse positions are in window coordinates
		int width, height;
		glfwGetWindowSize(window, &width, &height);

		// Move the orbit target in the camera's right/up plane, scaled so the
		// scene follows the mouse at the current zoom level
		glm::vec2 delta = mouse_pos - pan_info.mouse_down_pos;
		glm::vec2 local = delta / glm::vec2(-width, height);
		if (camera.type() == Camera::ORTHOGRAPHIC)
			local *= camera.orthographic_scale();
		else
			local *= camera.target_distance();
		camera.set_target(pan_info.target + pan_info.right * local.x + pan_info.up * local.y);
		repaint();
	}
	else if (glfwGetMouseButton(window, GLFW_MOUSE_BUTTON_1) == GLFW_PRESS)
	{
		camera.trackball(old_pos, new_pos);
		repaint();
	}
}

// Scroll: zoom by moving the camera closer to / farther from the target
static void on_scroll(GLFWwindow *window, double xoffset, double yoffset)
{
	if (!std::isnormal(yoffset))
		return;

	// Scroll up zooms in, scroll down zooms out, by 12.5% per notch
	float factor;
	if (yoffset > 0.0)
		factor = 1.0f / 1.125f;
	else
		factor = 1.125f;

	if (camera.type() == Camera::ORTHOGRAPHIC)
		camera.set_orthographic_scale(camera.orthographic_scale() * factor);
	camera.set_target_distance(camera.target_distance() * factor);

	repaint();
}
